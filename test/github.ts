// A stand-in for GitHub, which is outside Homing: the sign-in of a GitHub App and the part of its
// REST API Homing reads with. It keeps GitHub's side of the rules Homing relies on. A code works
// once, for ten minutes, only with the app's client secret, the PKCE verifier its challenge came
// from and the address it was issued for. A token lasts eight hours, and a refresh token works once:
// using it ends the token it came with, and GitHub refuses it after, as bad_refresh_token, in an
// answer that's a 200 all the same. A person who withdraws the app's authorization loses every token.
//
// Its people have accounts, its organizations repositories, which some people can read, and the app
// is installed on some organizations, each installation with the repositories it was given. On the
// app's install page, a person installs it on their own account, or on an organization they own, for
// the repositories they choose, or changes what an installation there reaches; on one they don't
// own, GitHub sends its owners a request, and nothing is installed. An owner can suspend an
// installation, which GitHub still lists, saying since when, and which reaches nothing. Either way, GitHub sends their
// browser to the app's Setup URL with the state the page was given, what came of it as setup_action,
// and the installation's id, but for a request. A
// person's token lists only the installations, and in them the repositories, the app was installed
// on that the person can read, and reads only those, and any public repository, as GitHub lets an
// app's token read public ones; anything else answers 404, as a private repository does. A
// repository is reached by its numeric id, whatever it's called now. It's built from commits, each a
// whole snapshot of its files, newest first, and read at any commit by path with the object media
// type, as GitHub documents it: a file with its content in base64 up to 1 MB and without it above,
// and its git blob id; a folder with its first 1,000 entries, without saying there are more; a
// symbolic link to a file in the repository followed to that file, as GitHub answers it: the link's
// own name, path and blob id with the file's size and content; a link to anything else as a link;
// and a submodule, which a folder's list calls a file, as GitHub documents it. A repository without
// commits answers 409. Its history can be rewritten, as a force-push does, after which GitHub
// doesn't keep the commits it left out. It refuses in GitHub's own shape, with a message and where
// it's documented.
//
// The newest commit answers with an ETag, as GitHub's lists do, and a 304 when asked with it again
// while nothing changed. A commit's archive, its zipball, is a redirect to a link on an archive host
// of its own, which works for five minutes and refuses a request that carries a token, with a zip
// as git archive makes one: every file in one folder named for the commit, a symbolic link with its
// mode, a submodule as an empty folder, and every text file with CRLF line endings when the
// repository's .gitattributes says eol=crlf, as for `* text eol=crlf`. A commit can be given a zip
// no git archive makes, crafted to unpack to far more than it is.
//
// It counts what it's asked, and can limit how often it's asked, saying until when, go down, answer
// slowly or badly: cut short, not JSON, not what GitHub documents, or a 404 that isn't GitHub's own.
// It can keep a repository from the app with a 403, as an organization can. Its archive host can
// answer slowly, and counts the most downloads it answered at once, and its zipball can lead
// somewhere else.
//
// Its commits list as git's log does, in the order they were made on the default branch, newest
// first unless a clock was wrong, 100 a page at most, the page counted from the newest, so a push
// moves them, between two moments by the committer's date, both ends in, as GitHub's since and until
// take them. A commit is read by its whole id, with the files it changed since its first parent, 300
// a page, saying in a Link header when there are more, each with how many lines changed and its
// change's lines as a patch: hunks, with three lines around each change, as git writes them. A file
// moved with nothing in it changed is renamed, from the path it had, without a patch, as are a change
// to a file's mode alone, an empty file, a file that isn't text and a change larger than GitHub
// shows. A commit made off the default branch, on another branch or in a fork, is read by its id and
// at it all the same, as GitHub serves a fork's commits through the repository it was forked from,
// though it's never listed. A commit it doesn't keep answers 422, as GitHub's does, and asked for its
// id alone as text, it answers that.

import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32, deflateRawSync } from 'node:zlib';
import { zipSync, type Zippable } from 'fflate';
import type { GitHubSettings } from '../src/github.ts';

/** Someone's GitHub account. */
export interface GitHubAccount {
  id: number;
  login: string;
  name: string;
}

/** A file as a commit holds it: text, text that can be run, bytes, a symbolic link to another path, or another repository, a submodule. */
export type GitFile = string | { executable: string } | Uint8Array | { link: string } | { submodule: string };

/**
 * A commit: who made it, when it was committed, and authored, where that's earlier, as after a
 * rebase, its message, the other commits it merges, every file in the repository then, and, for one
 * made off the default branch, the commit it was made on.
 */
interface Commit {
  sha: string;
  message: string;
  author: { name: string; email: string };
  at: Date;
  authored?: Date;
  merges: string[];
  files: Map<string, GitFile>;
  parent?: string;
}

/** A repository, by its numeric id, with who can read it, whether everyone can, its commits on the default branch, newest first, and those made elsewhere, on another branch or in a fork. */
export interface Repository {
  id: number;
  owner: string;
  name: string;
  readers: Set<number>;
  public: boolean;
  commits: Commit[];
  elsewhere: Commit[];
}

/** The app installed on an organization, with the repositories it was given, and since when it's suspended, if it is. */
interface Installation {
  id: number;
  owner: string;
  repositories: Set<number>;
  suspendedAt?: Date;
}

/** How GitHub answers a request badly: with a 200 all the same, or with a 404 page that isn't GitHub's, as from something in between. */
export type Badly = 'cut short' | 'not JSON' | 'not what GitHub documents' | 'not GitHub’s 404';

/** The most bytes of a file GitHub gives with it, the most entries of a folder, and how many files of a commit it gives a page. */
const contentMost = 1_048_576;
const entriesMost = 1_000;
const filesPage = 300;

/** Where GitHub documents an error, as each of its refusals says. */
const documented = 'https://docs.github.com/rest';

/** The id git gives these bytes as a file. */
const blobId = (bytes: Uint8Array) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

let next = 1000;
const nextId = () => ++next;

export class GitHubStandIn {
  readonly clientId = `Iv23${randomBytes(8).toString('hex')}`;
  readonly secret = randomBytes(20).toString('hex');
  readonly app = 'homing-test';
  /**
   * What it was asked: codes redeemed, refreshes, calls to the API, and of those, lists of
   * installations and of their repositories, repositories, lists of commits, of those how many it
   * answered unchanged, commits by their id, contents and archives; and downloads from its archive
   * host, and of those how many carried a token, which it refused.
   */
  readonly asked = { codes: 0, refreshes: 0, api: 0, installations: 0, repositories: 0, repository: 0, commits: 0, commit: 0, unchanged: 0, contents: 0, archives: 0, downloads: 0, tokened: 0 };
  /** Every link to an archive it gave, so tests can look for them where they mustn't be. */
  readonly links: string[] = [];
  /** Every token it handed out, so tests can look for them where they mustn't be. */
  readonly issued: string[] = [];
  /** The last sign-in page Homing sent someone to, as GitHub got its parameters. */
  lastSignIn?: URLSearchParams;
  /** The app's Setup URL, as its owner registered it, where GitHub sends people after its install page. */
  setupUrl?: string;
  /** Requests to install the app, which an organization's owners get, and nothing comes of until one of them installs it. */
  readonly requests: { owner: string; by: number; repositories: number[] }[] = [];
  private readonly owners = new Map<string, Set<number>>();
  /** The media types Homing asked for contents with, and for a commit by its id. */
  readonly accepted: string[] = [];
  readonly acceptedForCommits: string[] = [];
  /** The most requests it was answering at once since this was last set to 0, and the most downloads its archive host was. */
  mostAtOnce = 0;
  mostDownloadsAtOnce = 0;
  private atOnce = 0;
  private downloadsAtOnce = 0;
  private forbidden?: number;
  private readonly accounts = new Map<number, GitHubAccount>();
  private readonly repositories = new Map<number, Repository>();
  private readonly installations: Installation[] = [];
  private readonly codes = new Map<string, { account: GitHubAccount; redirectUri: string; challenge: string; expiresAt: number; used: boolean }>();
  private readonly refreshTokens = new Map<string, { account: GitHubAccount; access: string; used: boolean }>();
  private readonly accessTokens = new Map<string, { account: GitHubAccount; expiresAt: number }>();
  private limit?: { status: 403 | 429; retryAfter?: number; reset?: number };
  private down?: number;
  private delay = 0;
  private badly?: { how: Badly; only: RegExp };
  private onRefresh?: () => Promise<void>;
  private onListed?: () => void;
  private archiveDelay = 0;
  private archivesElsewhere?: string;
  private readonly archiveLinks = new Map<string, { repository: Repository; commit: Commit; until: number }>();
  private readonly zips = new Map<string, Buffer>();
  private server?: Server;
  private archiveServer?: Server;
  url!: string;
  /** Its archive host, where a zipball's link leads. */
  archives!: string;

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      this.mostAtOnce = Math.max(this.mostAtOnce, ++this.atOnce);
      res.on('close', () => this.atOnce--);
      void this.handle(req).then(
        ({ status, body, headers = {}, badly }) => {
          // A redirect, or nothing changed: no body.
          if (status === 302 || status === 304) return res.writeHead(status, headers).end();
          const text = typeof body === 'string' && !badly ? body : JSON.stringify(badly === 'not what GitHub documents' ? {} : body);
          if (badly === 'not JSON') return res.writeHead(status, { 'content-type': 'text/html' }).end('<html><body>Something went wrong</body></html>');
          if (badly === 'not GitHub’s 404') return res.writeHead(404, { 'content-type': 'text/html' }).end('<html><body>404 Not Found</body></html>');
          if (badly !== 'cut short') return res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(text);
          // The whole length promised, half of it sent, and the connection dropped.
          res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) });
          res.write(text.slice(0, Math.floor(text.length / 2)));
          setTimeout(() => res.destroy(), 20);
        },
        () => res.writeHead(500).end(),
      );
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    this.archiveServer = createServer((req, res) => void this.download(req, res).catch(() => res.destroy()));
    await new Promise<void>((resolve) => this.archiveServer!.listen(0, '127.0.0.1', resolve));
    this.archives = `http://127.0.0.1:${(this.archiveServer.address() as AddressInfo).port}`;
    return this;
  }

  async close() {
    for (const server of [this.server, this.archiveServer]) {
      server?.closeAllConnections();
      await new Promise((resolve) => server?.close(resolve));
    }
  }

  /** Homing's settings for this stand-in. */
  settings(): GitHubSettings {
    return { clientId: this.clientId, secret: this.secret, app: this.app, login: this.url, api: this.url, archives: this.archives };
  }

  /** A new GitHub account. */
  account(name: string): GitHubAccount {
    const account = { id: nextId(), login: `${name.toLowerCase()}-${randomBytes(3).toString('hex')}`, name };
    this.accounts.set(account.id, account);
    return account;
  }

  /** A new repository of an organization, without commits, that these people can read, or everyone, when it's public. */
  repository(owner: string, name: string, readers: GitHubAccount[], { public: everyone = false } = {}): Repository {
    const repository = { id: nextId(), owner, name, readers: new Set(readers.map((reader) => reader.id)), public: everyone, commits: [], elsewhere: [] };
    this.repositories.set(repository.id, repository);
    return repository;
  }

  /**
   * Someone commits to a repository's default branch: these files, added or changed, and those given
   * as null deleted, everything else as it was, at a moment, authored earlier where given, merging
   * other commits where given. Returns the commit's id.
   */
  commit(
    repository: Repository,
    files: Record<string, GitFile | null>,
    { message = 'Update', by = { name: 'Ana Berg', email: 'ana@acme.test' }, at = new Date(), authored, merges = [] }: { message?: string; by?: { name: string; email: string }; at?: Date; authored?: Date; merges?: string[] } = {},
  ): string {
    const snapshot = new Map(repository.commits[0]?.files ?? []);
    for (const [path, file] of Object.entries(files)) {
      if (file === null) snapshot.delete(path);
      else snapshot.set(path, file);
    }
    const sha = createHash('sha1').update(`${repository.id} ${repository.commits.length} ${randomBytes(8).toString('hex')}`).digest('hex');
    const whole = (moment: Date) => new Date(Math.floor(moment.getTime() / 1000) * 1000);
    repository.commits.unshift({ sha, message, author: by, at: whole(at), ...(authored && { authored: whole(authored) }), merges, files: snapshot });
    return sha;
  }

  /**
   * Someone commits off the default branch, on another branch or in a fork of the repository: these
   * files on the newest commit of the default branch. Returns the commit's id.
   */
  commitElsewhere(repository: Repository, files: Record<string, GitFile>, { message = 'Try something', by = { name: 'Ana Berg', email: 'ana@acme.test' }, at = new Date() } = {}): string {
    const [head] = repository.commits;
    const sha = createHash('sha1').update(`${repository.id} elsewhere ${randomBytes(8).toString('hex')}`).digest('hex');
    repository.elsewhere.push({ sha, message, author: by, at: new Date(Math.floor(at.getTime() / 1000) * 1000), merges: [], files: new Map([...head.files, ...Object.entries(files)]), parent: head.sha });
    return sha;
  }

  /** Runs this once, the next time it answers a page of a repository's commits, as when someone pushes meanwhile. */
  whenListed(what: () => void) {
    this.onListed = what;
  }

  /**
   * Someone rewrites the default branch's history from before this commit, as a force-push does, and
   * GitHub keeps neither it nor those after it: asked for at one of them, it answers that there's no
   * such commit, a 404.
   */
  rewrite(repository: Repository, from: string) {
    const at = repository.commits.findIndex((commit) => commit.sha === from);
    if (at < 0) throw new Error(`${repository.name} has no commit ${from}`);
    repository.commits.splice(0, at + 1);
  }

  /** An organization's owner installs the app, for these repositories of the organization. */
  install(owner: string, repositories: Repository[]): Installation {
    const installation = { id: nextId(), owner, repositories: new Set(repositories.map((repository) => repository.id)) };
    this.installations.push(installation);
    return installation;
  }

  /** These people own an organization, so they can install apps on it. Everyone owns their own account. */
  own(owner: string, accounts: GitHubAccount[]) {
    this.owners.set(owner, new Set([...(this.owners.get(owner) ?? []), ...accounts.map((account) => account.id)]));
  }

  /**
   * The person, on the app's install page at this address, chooses their own account or an
   * organization, and repositories of it: installs the app there for them, or where it's installed
   * already, has it reach these from now on; or, on an organization they don't own, sends its owners
   * a request. Where GitHub sends their browser back to: the Setup URL, with what came of it.
   */
  installPage(address: string, account: GitHubAccount, owner: string, repositories: Repository[]): string {
    const page = new URL(address);
    if (page.origin !== this.url || page.pathname !== `/apps/${this.app}/installations/new`) throw new Error(`That isn't the app's install page: ${address}`);
    if (!this.setupUrl) throw new Error('The app has no Setup URL');
    const back = new URL(this.setupUrl);
    const answer = (fields: Record<string, string>) => {
      const state = page.searchParams.get('state');
      back.search = new URLSearchParams({ ...fields, ...(state !== null && { state }) }).toString();
      return back.toString();
    };
    if (owner !== account.login && !this.owners.get(owner)?.has(account.id)) {
      this.requests.push({ owner, by: account.id, repositories: repositories.map((repository) => repository.id) });
      return answer({ setup_action: 'request' });
    }
    const installed = this.installations.find((installation) => installation.owner === owner);
    if (installed) {
      installed.repositories = new Set(repositories.map((repository) => repository.id));
      return answer({ installation_id: String(installed.id), setup_action: 'update' });
    }
    return answer({ installation_id: String(this.install(owner, repositories).id), setup_action: 'install' });
  }

  /** The organization's owner suspends the app's installation: GitHub still lists it, and the app reaches nothing through it. */
  suspend(installation: Installation) {
    installation.suspendedAt = new Date();
  }

  /** The organization's owner takes a repository out of the app's installation. */
  takeOut(installation: Installation, repository: Repository) {
    installation.repositories.delete(repository.id);
  }

  /** The repository is renamed, or moved to another organization, keeping its id. */
  rename(repository: Repository, name: string, owner = repository.owner) {
    Object.assign(repository, { name, owner });
  }

  /** Someone can't read the repository any more, as when they leave the team that could. */
  removeAccess(repository: Repository, account: GitHubAccount) {
    repository.readers.delete(account.id);
  }

  /** Someone withdraws the app's authorization, under Settings, Applications: every token they had stops working. */
  withdraw(account: GitHubAccount) {
    for (const [token, held] of this.accessTokens) if (held.account.id === account.id) this.accessTokens.delete(token);
    for (const [token, held] of this.refreshTokens) if (held.account.id === account.id) this.refreshTokens.delete(token);
  }

  /** The person signs in on GitHub's page at this address with an account and authorizes the app: where GitHub sends their browser back to. */
  signIn(address: string, account: GitHubAccount): string {
    const asked = new URL(address).searchParams;
    if (asked.get('client_id') !== this.clientId || asked.get('code_challenge_method') !== 'S256' || !asked.get('code_challenge')) throw new Error(`GitHub wouldn't sign in for ${address}`);
    this.lastSignIn = asked;
    const code = randomBytes(10).toString('hex');
    this.codes.set(code, { account, redirectUri: asked.get('redirect_uri')!, challenge: asked.get('code_challenge')!, expiresAt: Date.now() + 10 * 60_000, used: false });
    const back = new URL(asked.get('redirect_uri')!);
    back.search = new URLSearchParams({ code, state: asked.get('state')! }).toString();
    return back.toString();
  }

  /** GitHub limits how often it's asked from now on: a 403 with no requests left until a moment this many seconds away, or a 429 that says to retry after so many; or not at all again. */
  throttle(how?: { status: 403; reset: number } | { status: 429; retryAfter?: number }) {
    this.limit = how && { ...how, ...('reset' in how && { reset: Math.floor(Date.now() / 1000) + how.reset }) };
  }

  /** GitHub's API is down from now on, with this status, or answers again with 0. */
  outage(status = 503) {
    this.down = status || undefined;
  }

  /** GitHub's API answers after this many milliseconds, or at once again with 0. */
  slow(milliseconds: number) {
    this.delay = milliseconds;
  }

  /** GitHub's API answers the requests that match with a 200 that's no answer, or as it should again without how. */
  answerBadly(how?: Badly, only = /./) {
    this.badly = how && { how, only };
  }

  /** Its archive host answers after this many milliseconds, or at once again with 0. */
  slowArchives(milliseconds: number) {
    this.archiveDelay = milliseconds;
  }

  /** GitHub answers a 403 for this repository from now on, not a limit, as when its organization keeps it from apps for now; or for none again without one. */
  forbid(repository?: Repository) {
    this.forbidden = repository?.id;
  }

  /**
   * Its archive host gives a zip no git archive makes for this commit: so many files, each holding the
   * same bytes, compressed once and repeated, so a few megabytes of it unpack to far more.
   */
  craft(repository: Repository, sha: string, count: number, bytes: Uint8Array) {
    const top = `${repository.owner}-${repository.name}-${sha.slice(0, 7)}/`;
    const packed = deflateRawSync(bytes);
    const crc = crc32(bytes);
    const parts: Buffer[] = [];
    const list: Buffer[] = [];
    let offset = 0;
    for (let n = 0; n < count; n++) {
      const name = Buffer.from(`${top}${n}`);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(8, 8);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(packed.length, 18);
      local.writeUInt32LE(bytes.length, 22);
      local.writeUInt16LE(name.length, 26);
      parts.push(local, name, packed);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE((3 << 8) | 20, 4);
      entry.writeUInt16LE(20, 6);
      entry.writeUInt16LE(8, 10);
      entry.writeUInt32LE(crc, 16);
      entry.writeUInt32LE(packed.length, 20);
      entry.writeUInt32LE(bytes.length, 24);
      entry.writeUInt16LE(name.length, 28);
      entry.writeUInt32LE((0o100644 << 16) >>> 0, 38);
      entry.writeUInt32LE(offset, 42);
      list.push(entry, name);
      offset += 30 + name.length + packed.length;
    }
    const size = list.reduce((sum, part) => sum + part.length, 0);
    // Past 65,535 files, the count is in ZIP64's end record, which its locator points to.
    const end64 = Buffer.alloc(56);
    end64.writeUInt32LE(0x06064b50, 0);
    end64.writeBigUInt64LE(44n, 4);
    end64.writeUInt16LE(45, 12);
    end64.writeUInt16LE(45, 14);
    end64.writeBigUInt64LE(BigInt(count), 24);
    end64.writeBigUInt64LE(BigInt(count), 32);
    end64.writeBigUInt64LE(BigInt(size), 40);
    end64.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + size), 8);
    locator.writeUInt32LE(1, 16);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Math.min(count, 0xffff), 8);
    end.writeUInt16LE(Math.min(count, 0xffff), 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(offset, 16);
    this.zips.set(sha, Buffer.concat([...parts, ...list, ...(count > 0xffff ? [end64, locator] : []), end]));
  }

  /** A zipball leads to a link at another address from now on, such as the API's own, or to its archive host again without one. */
  archivesAt(address?: string) {
    this.archivesElsewhere = address;
  }

  /** Runs this once, the next time Homing refreshes a sign-in, before GitHub looks at the refresh token, as when another Homing process refreshes meanwhile. */
  whenRefreshing(what: () => Promise<void>) {
    this.onRefresh = what;
  }

  /** Expires every access token, so the next use needs a refresh. */
  expireAccess() {
    for (const token of this.accessTokens.values()) token.expiresAt = Date.now() - 1000;
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown; headers?: Record<string, string>; badly?: Badly }> {
    const url = new URL(req.url ?? '/', this.url);
    if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
      let text = '';
      for await (const chunk of req) text += chunk;
      return { status: 200, body: await this.token(new URLSearchParams(text)) };
    }
    if (req.method !== 'GET') return { status: 404, body: { message: 'Not Found', documentation_url: documented } };
    this.asked.api++;
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
    const held = bearer ? this.accessTokens.get(bearer) : undefined;
    if (!held || held.expiresAt < Date.now()) return { status: 401, body: { message: 'Bad credentials', documentation_url: documented } };
    if (this.delay) await new Promise((resolve) => setTimeout(resolve, this.delay));
    if (this.limit?.status === 429) return { status: 429, body: { message: 'You have exceeded a secondary rate limit.' }, ...(this.limit.retryAfter !== undefined && { headers: { 'retry-after': String(this.limit.retryAfter) } }) };
    if (this.limit) return { status: 403, body: { message: `API rate limit exceeded for user ID ${held.account.id}.` }, headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(this.limit.reset) } };
    if (this.down) return { status: this.down, body: { message: 'Service unavailable' } };
    const answer = this.api(held.account, url, String(req.headers.accept ?? ''), req.headers['if-none-match']);
    return answer.status === 200 && this.badly?.only.test(url.pathname + url.search) ? { ...answer, badly: this.badly.how } : answer;
  }

  /** GitHub's token endpoint: a code, with the app's secret and the PKCE verifier, or a refresh token, once each. */
  private async token(form: URLSearchParams): Promise<Record<string, unknown>> {
    if (form.get('client_id') !== this.clientId || form.get('client_secret') !== this.secret) return { error: 'incorrect_client_credentials' };
    if (form.get('grant_type') === 'refresh_token') {
      this.asked.refreshes++;
      const what = this.onRefresh;
      this.onRefresh = undefined;
      await what?.();
      const kept = this.refreshTokens.get(form.get('refresh_token') ?? '');
      if (!kept || kept.used) return { error: 'bad_refresh_token', error_description: 'The refresh token passed is incorrect or expired.' };
      kept.used = true;
      this.accessTokens.delete(kept.access);
      return this.tokensFor(kept.account);
    }
    this.asked.codes++;
    const issued = this.codes.get(form.get('code') ?? '');
    const verifier = form.get('code_verifier') ?? '';
    if (!issued || issued.used || issued.expiresAt < Date.now() || issued.redirectUri !== form.get('redirect_uri') || createHash('sha256').update(verifier).digest('base64url') !== issued.challenge) {
      return { error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' };
    }
    issued.used = true;
    return this.tokensFor(issued.account);
  }

  private tokensFor(account: GitHubAccount): Record<string, unknown> {
    const access = `ghu_${randomBytes(18).toString('base64url')}`;
    const refresh = `ghr_${randomBytes(36).toString('base64url')}`;
    this.accessTokens.set(access, { account, expiresAt: Date.now() + 8 * 3600_000 });
    this.refreshTokens.set(refresh, { account, access, used: false });
    this.issued.push(access, refresh);
    return { access_token: access, expires_in: 28800, refresh_token: refresh, refresh_token_expires_in: 15897600, scope: '', token_type: 'bearer' };
  }

  /** Whether the app was installed on a repository the person can read, which is all their token lists. */
  private reaches(account: GitHubAccount, repository: Repository | undefined): repository is Repository {
    return Boolean(repository?.readers.has(account.id) && this.installations.some((installation) => !installation.suspendedAt && installation.repositories.has(repository.id)));
  }

  /** Whether the person's token reads a repository: one it reaches, or any public one. */
  private reads(account: GitHubAccount, repository: Repository | undefined): repository is Repository {
    return Boolean(repository?.public) || this.reaches(account, repository);
  }

  private api(account: GitHubAccount, url: URL, accept: string, etag?: string): { status: number; body: unknown; headers?: Record<string, string> } {
    const notFound = { status: 404, body: { message: 'Not Found', documentation_url: documented } };
    const page = <T>(all: T[]) => {
      const size = Math.min(Number(url.searchParams.get('per_page') ?? 30), 100);
      const at = Math.max(Number(url.searchParams.get('page') ?? 1), 1);
      return all.slice((at - 1) * size, at * size);
    };
    const path = url.pathname;
    if (path === '/user') return { status: 200, body: { id: account.id, login: account.login, name: account.name, type: 'User' } };
    // The installations with a repository the person can read, suspended or not.
    const visible = this.installations.filter((installation) => [...installation.repositories].some((id) => this.repositories.get(id)?.readers.has(account.id)));
    if (path === '/user/installations') {
      this.asked.installations++;
      return {
        status: 200,
        body: {
          total_count: visible.length,
          installations: page(visible).map((installation) => ({ id: installation.id, account: { login: installation.owner, type: 'Organization' }, repository_selection: 'selected', suspended_at: installation.suspendedAt?.toISOString() ?? null, suspended_by: null })),
        },
      };
    }
    const listing = /^\/user\/installations\/(\d+)\/repositories$/.exec(path);
    if (listing) {
      this.asked.repositories++;
      const installation = visible.find((one) => one.id === Number(listing[1]));
      if (!installation) return notFound;
      const repositories = [...installation.repositories].map((id) => this.repositories.get(id)!).filter((repository) => this.reaches(account, repository));
      return { status: 200, body: { total_count: repositories.length, repositories: page(repositories).map((repository) => this.repositoryOf(repository)) } };
    }
    const [, id, rest = ''] = /^\/repositories\/(\d+)(\/.*)?$/.exec(path) ?? [];
    const repository = id ? this.repositories.get(Number(id)) : undefined;
    const contents = /^\/contents(?:\/(.*))?$/.exec(rest);
    const zipball = /^\/zipball\/([0-9a-f]{40})$/.exec(rest);
    const one = /^\/commits\/([^/]+)$/.exec(rest);
    // Counted whether or not the person reaches it, which they learn nothing of.
    if (id && rest === '') this.asked.repository++;
    if (id && rest === '/commits') this.asked.commits++;
    if (id && one) {
      this.asked.commit++;
      this.acceptedForCommits.push(accept);
    }
    if (id && zipball) this.asked.archives++;
    if (id && contents) {
      this.asked.contents++;
      this.accepted.push(accept);
    }
    if (!this.reads(account, repository)) return notFound;
    if (repository.id === this.forbidden) return { status: 403, body: { message: 'Resource not accessible by integration', documentation_url: documented } };
    if (rest === '') return { status: 200, body: this.repositoryOf(repository) };
    if (rest === '/commits' || one) {
      if (repository.commits.length === 0) return { status: 409, body: { message: 'Git Repository is empty.', documentation_url: documented } };
    }
    if (one) {
      const commit = this.commitIn(repository, one[1]);
      if (!commit) return { status: 422, body: { message: `No commit found for SHA: ${one[1]}`, documentation_url: documented } };
      if (accept === 'application/vnd.github.sha') return { status: 200, body: commit.sha, headers: { 'content-type': 'application/vnd.github.sha; charset=utf-8' } };
      const files = this.changesOf(repository, commit);
      // The files 300 a page, the rest by the next page's link.
      const at = Math.max(Number(url.searchParams.get('page') ?? 1), 1);
      const next = files.length > at * filesPage ? { link: `<${this.url}${path}?page=${at + 1}>; rel="next", <${this.url}${path}?page=${Math.ceil(files.length / filesPage)}>; rel="last"` } : undefined;
      return { status: 200, body: { ...this.commitOf(repository, commit), files: files.slice((at - 1) * filesPage, at * filesPage) }, ...(next && { headers: next }) };
    }
    if (rest === '/commits') {
      // Between two moments, by the committer's date, both ends in, as git takes them.
      const [since, until] = ['since', 'until'].map((name) => (url.searchParams.has(name) ? new Date(url.searchParams.get(name)!) : undefined));
      const listed = repository.commits.filter((commit) => (!since || commit.at >= since) && (!until || commit.at <= until));
      const body = page(listed).map((commit) => this.commitOf(repository, commit));
      const listing = this.onListed;
      this.onListed = undefined;
      listing?.();
      // As GitHub does, of what it answers, so it's the same while nothing changed.
      const tag = `W/"${createHash('sha256').update(JSON.stringify(body)).digest('hex')}"`;
      if (etag === tag) {
        this.asked.unchanged++;
        return { status: 304, body: undefined, headers: { etag: tag } };
      }
      return { status: 200, body, headers: { etag: tag } };
    }
    if (zipball) {
      const commit = repository.commits.find((one) => one.sha === zipball[1]);
      if (!commit) return notFound;
      const token = randomBytes(16).toString('hex');
      this.archiveLinks.set(token, { repository, commit, until: Date.now() + 5 * 60_000 });
      const location = `${this.archivesElsewhere ?? this.archives}/${repository.owner}/${repository.name}/legacy.zip/${commit.sha}?token=${token}`;
      this.links.push(location);
      return { status: 302, body: undefined, headers: { location } };
    }
    if (!contents || repository.commits.length === 0) return notFound;
    const ref = url.searchParams.get('ref');
    const commit = ref ? this.commitIn(repository, ref) : repository.commits[0];
    if (!commit) return { status: 404, body: { message: `No commit found for the ref ${ref}`, documentation_url: documented } };
    const wanted = (contents[1] ?? '').split('/').map(decodeURIComponent).join('/').replace(/\/$/, '');
    return this.contentsAt(repository, commit, wanted, accept.includes('application/vnd.github.object')) ?? notFound;
  }

  /** Its archive host: a link it gave, for five minutes, to anyone without a token, which it refuses. */
  private async download(req: IncomingMessage, res: ServerResponse) {
    this.asked.downloads++;
    this.mostDownloadsAtOnce = Math.max(this.mostDownloadsAtOnce, ++this.downloadsAtOnce);
    res.on('close', () => this.downloadsAtOnce--);
    if (req.headers.authorization) {
      this.asked.tokened++;
      return res.writeHead(400).end('Requests with a token are not accepted here.');
    }
    if (this.archiveDelay) await new Promise((resolve) => setTimeout(resolve, this.archiveDelay));
    const link = this.archiveLinks.get(new URL(req.url ?? '/', this.archives).searchParams.get('token') ?? '');
    if (!link || link.until < Date.now()) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/zip' }).end(this.zipOf(link.repository, link.commit));
  }

  /**
   * A commit as git archive makes it a zip: a folder named for the repository and the commit, every
   * folder in it as an entry of its own, text deflated, bytes stored, a symbolic link with its mode,
   * holding where it points, and a submodule as an empty folder. Text has CRLF line endings when the
   * repository's .gitattributes says eol=crlf.
   */
  private zipOf(repository: Repository, commit: Commit): Buffer {
    const made = this.zips.get(commit.sha);
    if (made) return made;
    const top = `${repository.owner}-${repository.name}-${commit.sha.slice(0, 7)}/`;
    const crlf = /\beol=crlf\b/.test(String(commit.files.get('.gitattributes') ?? ''));
    const folder = [new Uint8Array(0), { os: 3, attrs: 16 }] as const;
    const entries: Zippable = { [top]: [...folder] };
    for (const [path, file] of [...commit.files].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const parts = path.split('/');
      for (let n = 1; n < parts.length; n++) entries[`${top}${parts.slice(0, n).join('/')}/`] ??= [...folder];
      if (typeof file === 'string') entries[`${top}${path}`] = [Buffer.from(crlf ? file.replace(/\r?\n/g, '\r\n') : file), { level: 6 }];
      else if (file instanceof Uint8Array) entries[`${top}${path}`] = [file, { level: 0 }];
      else if ('executable' in file) entries[`${top}${path}`] = [Buffer.from(file.executable), { level: 6, os: 3, attrs: (0o100755 << 16) >>> 0 }];
      else if ('link' in file) entries[`${top}${path}`] = [Buffer.from(file.link), { level: 0, os: 3, attrs: (0o120777 << 16) >>> 0 }];
      else entries[`${top}${path}/`] = [...folder];
    }
    const zip = Buffer.from(zipSync(entries));
    this.zips.set(commit.sha, zip);
    return zip;
  }

  private repositoryOf(repository: Repository) {
    return { id: repository.id, name: repository.name, full_name: `${repository.owner}/${repository.name}`, private: !repository.public, visibility: repository.public ? 'public' : 'private', owner: { login: repository.owner }, default_branch: 'main' };
  }

  /** A commit of the repository by its whole id, on the default branch or off it. */
  private commitIn(repository: Repository, sha: string): Commit | undefined {
    return [...repository.commits, ...repository.elsewhere].find((commit) => commit.sha === sha);
  }

  /** The commit a commit was made on, its first parent, if it has one. */
  private parentOf(repository: Repository, commit: Commit): Commit | undefined {
    if (commit.parent) return this.commitIn(repository, commit.parent);
    return repository.commits[repository.commits.indexOf(commit) + 1];
  }

  private commitOf(repository: Repository, commit: Commit) {
    const date = (at: Date) => at.toISOString().replace(/\.\d+Z$/, 'Z');
    const signature = { name: commit.author.name, email: commit.author.email, date: date(commit.at) };
    const first = this.parentOf(repository, commit);
    const parents = [...(first ? [first.sha] : []), ...commit.merges].map((sha) => ({ sha, url: `https://api.github.com/repos/${repository.owner}/${repository.name}/commits/${sha}` }));
    return {
      sha: commit.sha,
      commit: { author: { ...signature, date: date(commit.authored ?? commit.at) }, committer: signature, message: commit.message },
      author: null,
      committer: null,
      parents,
    };
  }

  /**
   * What a commit changed since its first parent, as GitHub lists it: each file by path, added,
   * removed, modified, renamed from the path it had when nothing in it changed, or changed when only
   * its mode did, with how many lines changed, and, for a text file whose lines changed, the change
   * as git writes it: one hunk, from three lines before the first line that changed to three after
   * the last, unless the file is larger than GitHub gives with it. Anything else has no patch.
   */
  private changesOf(repository: Repository, commit: Commit) {
    const before = this.parentOf(repository, commit)?.files ?? new Map<string, GitFile>();
    const bytes = (file: GitFile | undefined) =>
      file === undefined ? undefined : typeof file === 'string' ? Buffer.from(file) : file instanceof Uint8Array ? Buffer.from(file) : 'executable' in file ? Buffer.from(file.executable) : Buffer.from(JSON.stringify(file));
    // A file as git tells it apart: its bytes, and whether it's text that can be run, bytes, a link or a submodule.
    const key = (file: GitFile | undefined) => (file === undefined ? '' : `${typeof file === 'string' ? 'text' : file instanceof Uint8Array ? 'bytes' : Object.keys(file)[0]} ${bytes(file)!.toString('hex')}`);
    const same = (a: GitFile | undefined, b: GitFile | undefined) => key(a) === key(b);
    const text = (file: GitFile | undefined) => (file === undefined ? '' : typeof file === 'string' ? file : typeof file === 'object' && 'executable' in file ? file.executable : undefined);
    const lines = (file: string) => (file === '' ? [] : file.replace(/\n$/, '').split('\n'));
    const changed = [...new Set([...before.keys(), ...commit.files.keys()])].sort().filter((path) => !same(before.get(path), commit.files.get(path)));
    // A file added with exactly what a file removed held is that file, renamed.
    const renamed = new Map<string, string>();
    for (const path of changed) {
      if (before.has(path) || !commit.files.has(path)) continue;
      const from = changed.find((other) => !commit.files.has(other) && ![...renamed.values()].includes(other) && Buffer.compare(bytes(before.get(other))!, bytes(commit.files.get(path))!) === 0);
      if (from) renamed.set(path, from);
    }
    return changed
      .filter((path) => ![...renamed.values()].includes(path))
      .map((path) => {
        const [was, is] = [before.get(path), commit.files.get(path)];
        const blob = `https://github.com/${repository.owner}/${repository.name}/blob/${commit.sha}/${path}`;
        const common = { sha: blobId(bytes(is) ?? Buffer.from('')), filename: path, blob_url: blob, raw_url: blob };
        if (renamed.has(path)) return { ...common, status: 'renamed', additions: 0, deletions: 0, changes: 0, previous_filename: renamed.get(path) };
        const status = was === undefined ? 'added' : is === undefined ? 'removed' : text(was) === text(is) && text(is) !== undefined ? 'changed' : 'modified';
        const [old, now] = [lines(text(was) ?? ''), lines(text(is) ?? '')];
        if (text(was) === undefined || text(is) === undefined || (old.length === 0 && now.length === 0) || status === 'changed') return { ...common, status, additions: 0, deletions: 0, changes: 0 };
        // The lines alike at the start and at the end, and between them what changed, with three lines around it.
        let head = 0;
        while (head < old.length && head < now.length && old[head] === now[head]) head++;
        let tail = 0;
        while (tail < old.length - head && tail < now.length - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
        const [first, around] = [Math.max(0, head - 3), (end: number) => Math.min(end, 3)];
        const after = around(tail);
        const kept = (all: string[]) => all.slice(head, all.length - tail);
        const hunk = [...old.slice(first, head).map((line) => ` ${line}`), ...kept(old).map((line) => `-${line}`), ...kept(now).map((line) => `+${line}`), ...old.slice(old.length - tail, old.length - tail + after).map((line) => ` ${line}`)];
        const range = (start: number, count: number) => (count === 1 ? `${start}` : `${count === 0 ? start - 1 : start},${count}`);
        const [was_, is_] = [head - first + kept(old).length + after, head - first + kept(now).length + after];
        const patch = [`@@ -${range(first + 1, was_)} +${range(first + 1, is_)} @@`, ...hunk].join('\n');
        const counted = { additions: kept(now).length, deletions: kept(old).length, changes: kept(now).length + kept(old).length };
        const larger = [text(was)!, text(is)!].some((one) => Buffer.byteLength(one) > contentMost);
        return { ...common, status, ...counted, ...(!larger && { patch }) };
      });
  }

  /** What's at a path in a commit, as the contents endpoint gives it, or undefined when nothing is there. */
  private contentsAt(repository: Repository, commit: Commit, path: string, object: boolean): { status: number; body: unknown } | undefined {
    const at = (entry: string) => `https://api.github.com/repos/${repository.owner}/${repository.name}/contents/${entry}?ref=${commit.sha}`;
    const file = commit.files.get(path);
    const name = path.slice(path.lastIndexOf('/') + 1);
    const sha = (value: unknown) => createHash('sha1').update(JSON.stringify(value ?? path)).digest('hex');
    // A file's content in base64, up to the most GitHub gives with it.
    const given = (bytes: Buffer) => ({ size: bytes.length, encoding: bytes.length > contentMost ? 'none' : 'base64', content: bytes.length > contentMost ? '' : (bytes.toString('base64').match(/.{1,60}/g) ?? []).join('\n') + '\n' });
    if (file !== undefined) {
      if (typeof file === 'object' && 'link' in file) {
        // A link is a blob holding where it points. To a file in the repository, GitHub follows it:
        // the link's own name, path and blob id, with the size and content of the file it points to.
        // A link to anything else is shown as a link.
        const target = commit.files.get(file.link);
        const own = blobId(Buffer.from(file.link));
        if (typeof target === 'object' && 'executable' in target) return { status: 200, body: { type: 'file', name, path, sha: own, ...given(Buffer.from(target.executable)), url: at(path) } };
        if (typeof target === 'string' || target instanceof Uint8Array) return { status: 200, body: { type: 'file', name, path, sha: own, ...given(Buffer.from(target)), url: at(path) } };
        return { status: 200, body: { type: 'symlink', name, path, sha: own, size: file.link.length, target: file.link, url: at(path) } };
      }
      if (typeof file === 'object' && 'submodule' in file) return { status: 200, body: { type: 'submodule', name, path, sha: sha(file), size: 0, submodule_git_url: file.submodule, url: at(path) } };
      const bytes = Buffer.from(typeof file === 'object' && 'executable' in file ? file.executable : file);
      return { status: 200, body: { type: 'file', name, path, sha: blobId(bytes), ...given(bytes), url: at(path) } };
    }
    // A folder: what's directly in it, files and folders, by name, as GitHub orders them.
    const within = path ? `${path}/` : '';
    const names = new Map<string, 'file' | 'dir' | 'symlink' | 'submodule'>();
    for (const [one, held] of commit.files) {
      if (!one.startsWith(within)) continue;
      const [first, ...more] = one.slice(within.length).split('/');
      // A submodule is a file in a folder's list, as GitHub documents it for compatibility, and a submodule only read by its path.
      names.set(first, more.length ? 'dir' : typeof held === 'object' && 'link' in held ? 'symlink' : 'file');
    }
    if (names.size === 0) return undefined;
    const entries = [...names].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, entriesMost).map(([entry, type]) => ({ type, name: entry, path: `${within}${entry}`, sha: sha(entry), size: 0, url: at(`${within}${entry}`) }));
    return { status: 200, body: object ? { type: 'dir', name: name || '', path, sha: sha(path), size: 0, url: at(path), entries } : entries };
  }
}
