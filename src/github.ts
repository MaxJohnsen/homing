// GitHub, as a connector (connectors.ts). A person connects their GitHub account through this
// Homing's own GitHub App and adds repositories to a space, among those the app was installed on
// that they can read (spec §7). Homing then reads them live, as the person, with the user access
// token GitHub gives the app for them, which can do only what both the app and the person may. This
// is the sign-in, OAuth 2.0's authorization code flow with PKCE and the app's client secret, the
// app's install page, where someone the app reaches nothing of yet goes on to from signing in, and the
// calls to GitHub's REST API, which all read. A repository is reached by its numeric id, so renaming
// or moving it changes nothing, and its default branch is GitHub's to say each time. Searching its
// files asks GitHub for the newest commit every time, and downloads the archive of a new one from
// GitHub's archive host, which Homing reads in memory. Listing it by days asks for the commits on its
// default branch then, and for each one shown, the files it changed. Which of its guidance files for
// assistants it has comes from what a search read, or from its root when it's added or too large to
// search, and reading one pinned to a commit asks whether that's still the newest. What's about
// repositories in general is in repository.ts.

import { createHash } from 'node:crypto';
import type { Access, Connector, Dated, Found, Grant, Item, Tokens, TooMuch } from './connectors.ts';
import {
  archiveMost,
  commitFound,
  commitHas,
  commitItem,
  commitNamed,
  filesMatching,
  guidanceFiles,
  guidanceIn,
  ids,
  isGuidance,
  itemOf,
  Memory,
  messageShown,
  neverRead,
  pathId,
  pathOf,
  pinned,
  repository,
  shownBetween,
  textsIn,
  type Changed,
  type Commit,
  type Contents,
  type Texts,
} from './repository.ts';
import { ZipRefused } from './zip.ts';

/** How this Homing reaches GitHub: its GitHub App. */
export interface GitHubSettings {
  /** The app's client id and a client secret it generated. */
  clientId: string;
  secret: string;
  /** The app's name, as in github.com/apps/<name>, for where people install it. */
  app: string;
  /** Where GitHub signs people in, its REST API, and where a link from it leads to a repository's archive. Tests point them at a stand-in. */
  login: string;
  api: string;
  archives: string;
}

/**
 * This Homing's GitHub settings, from GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and GITHUB_APP, or
 * undefined when none is set. Some without the others, or an app's name GitHub wouldn't give,
 * stops Homing from starting, saying which.
 */
export function githubFromEnvironment(env: Record<string, string | undefined> = process.env): GitHubSettings | undefined {
  const clientId = env.GITHUB_CLIENT_ID?.trim();
  const secret = env.GITHUB_CLIENT_SECRET?.trim();
  const app = env.GITHUB_APP?.trim();
  if (!clientId && !secret && !app) return undefined;
  if (!clientId || !secret || !app) throw new Error('GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and GITHUB_APP go together: set all three, or none. See docs/deployment.md.');
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/i.test(app)) throw new Error('GITHUB_APP is the app’s name as in github.com/apps/<name>. See docs/deployment.md.');
  return { clientId, secret, app, login: 'https://github.com', api: 'https://api.github.com', archives: 'https://codeload.github.com' };
}

/** Where GitHub sends the person back to, the same on every Homing: after signing in, and after installing the app, its Setup URL. */
export const callbackPath = '/connections/github/callback';
export const setupPath = '/connections/github/setup';

/** What the app may do for the person, as Homing names it: read the contents of repositories it was installed on. */
const reading = ['contents:read'];

/** GitHub refused, with its error or what Homing made of the answer, such as bad_refresh_token. Never with a token in it. */
export class GitHubRefused extends Error {
  override name = 'GitHubRefused';
  readonly code: string;
  constructor(code: string) {
    // Only what GitHub's codes are made of, so nothing it sent can shape a log line.
    const plain = code.replace(/[^\w.-]/g, '').slice(0, 60);
    super(`GitHub refused: ${plain}`);
    this.code = plain;
  }
}

/** GitHub didn't answer, not in time, not as it documents, or asked Homing to wait. Trying again later may work. */
export class GitHubUnreachable extends Error {
  override name = 'GitHubUnreachable';
  /** How many seconds GitHub asked Homing to wait, when it limited how often Homing may ask and said until when. */
  readonly retryAfter?: number;
  constructor(what: string, retryAfter?: number) {
    super(`GitHub didn’t answer ${what}.`);
    this.retryAfter = retryAfter;
  }
}

/**
 * GitHub as a connector: the person's account, connected with no place of its own, and the
 * repositories they choose for a space. Its account is GitHub's numeric id for the person, in the
 * directory of GitHub's own host, and its address is their login.
 */
export function githubConnector(settings: GitHubSettings): Connector {
  // What Homing holds of each connection's repositories to search them, in this process only.
  const memory = new Memory();
  return {
    id: 'github',
    name: 'GitHub',
    vendor: 'GitHub',
    ready: true,
    settings: 'Check GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and GITHUB_APP, and the GitHub App. See docs/deployment.md.',
    ids,
    abilities: { 'read the repositories you add': ['contents:read'] },
    auth: {
      callback: callbackPath,
      scopes: reading,
      // GitHub has no scopes for an app: what it may do is the app's permissions, which its owner set.
      signIn: ({ redirectUri, state, challenge, loginHint }) => {
        const url = new URL('/login/oauth/authorize', settings.login);
        url.search = new URLSearchParams({
          client_id: settings.clientId,
          redirect_uri: redirectUri,
          state,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          allow_signup: 'false',
          // Someone with two accounts picks which one to connect.
          prompt: 'select_account',
          ...(loginHint && { login: loginHint }),
        }).toString();
        return url;
      },
      redeem: async ({ code, verifier, redirectUri }): Promise<Grant> => {
        const tokens = await token(settings, { code, redirect_uri: redirectUri, code_verifier: verifier });
        const user = await whoIs(settings, tokens.access);
        return { tenant: new URL(settings.login).host, account: String(user.id), username: user.login, scopes: reading, tokens };
      },
      account: async (grant) => {
        const user = await whoIs(settings, grant.tokens.access);
        if (String(user.id) !== grant.account) throw new GitHubRefused('another_account');
        return { address: user.login, name: user.name, reachesNone: await reachesNone(settings, grant.tokens.access) };
      },
      // Nothing of its own: the person chooses its repositories.
      own: () => [],
      // GitHub gives a new refresh token each time, and the one used works no more.
      refresh: (kept) => token(settings, { grant_type: 'refresh_token', refresh_token: kept }),
      // A code used before, or one that expired, as when the page is opened again.
      notice: (error) => (error instanceof GitHubRefused && error.code === 'bad_verification_code' ? 'expired' : undefined),
    },
    kinds: {
      repository: {
        words: repository,
        discover: async (access, resource) => {
          const get = asking(settings, await access.token(), access.signal);
          return resource === undefined ? repositoriesOf(get) : { places: await oneOf(get, resource) };
        },
        search: (access, words, most) => searchFiles(settings, memory, access, words, most),
        read: async (access, id) => {
          const token = await access.token();
          const get = asking(settings, token, access.signal);
          const sha = commitNamed(id);
          return sha ? readCommit(get, repositoryOf(access), sha) : readAt(get, repositoryOf(access), id, () => headNow(settings, memory, access, token));
        },
        pinned,
        between: async (access, window, words) => commitsBetween(asking(settings, await access.token(), access.signal), repositoryOf(access), window, words),
        guidance: (access) => guidanceOf(settings, memory, access),
        // The app's install page, with Homing's state, which GitHub gives back at the Setup URL with what came of it:
        // installed, updated, or a request to an organization's owners. The installation's id beside it is never used.
        more: {
          page: (state) => {
            const url = new URL(`/apps/${encodeURIComponent(settings.app)}/installations/new`, settings.login);
            url.search = new URLSearchParams({ state }).toString();
            return url;
          },
          back: setupPath,
          requested: (answer) => answer.get('setup_action') === 'request',
        },
      },
    },
    refused: (error) => {
      if (error instanceof GitHubUnreachable) return 'try later';
      if (error instanceof TooLarge) return 'too large';
      if (!(error instanceof GitHubRefused)) return undefined;
      // The person withdrew Homing's authorization, or six months went by.
      if (error.code === 'bad_refresh_token') return 'sign in again';
      if (['incorrect_client_credentials', 'redirect_uri_mismatch', 'expiring_tokens_off', 'foreign_redirect'].includes(error.code)) return 'homing settings';
      // A token refused before it expired, such as after another refresh.
      if (error.code === 'http_401') return 'renew';
      // A repository GitHub no longer shows the person, or one their organization keeps from Homing for now.
      if (error.code === 'not_shown' || error.code === 'forbidden') return 'not allowed';
      return 'refused';
    },
  };
}

/**
 * Whether the app reaches nothing the person can read: GitHub's first page of the installations
 * their token reaches lists none that isn't suspended, and says there are no more. One that GitHub
 * didn't answer, or not as it documents, counts as reaching some, so connecting goes on as it
 * would without the install page, where the list's own link still leads.
 */
async function reachesNone(settings: GitHubSettings, token: string): Promise<boolean> {
  try {
    const body = (await api(settings, token, `/user/installations?per_page=${pageSize}`, { signal: AbortSignal.timeout(requestTime) })) as Record<string, unknown> | undefined;
    const listed = body?.installations;
    if (!Array.isArray(listed) || body?.total_count !== listed.length) return false;
    return listed.every((installation) => typeof installation === 'object' && installation !== null && 'suspended_at' in installation && installation.suspended_at !== null);
  } catch {
    return false;
  }
}

/** The repository a place is, by GitHub's numeric id for it. */
function repositoryOf(access: Access): string {
  if (!/^\d{1,20}$/.test(access.resource)) throw new GitHubRefused('not_a_repository');
  return access.resource;
}

/** How many requests one use makes to GitHub at most, such as listing the repositories to choose from, how many at once, and how long each may take. */
const mostRequests = 40;
const mostAtOnce = 4;
const requestTime = 10_000;
/** How many repositories, or installations, GitHub gives on one page at most. */
const pageSize = 100;

/**
 * GitHub's REST API as the person, for one use, which asks at most so many times, and how many it has
 * left. Paged, with whether GitHub says there's a next page.
 */
interface Asking {
  (path: string, accept?: string): Promise<unknown>;
  paged(path: string): Promise<{ body: unknown; next: boolean }>;
  readonly left: number;
}

function asking(settings: GitHubSettings, token: string, signal: AbortSignal): Asking {
  let asked = 0;
  const count = () => {
    if (++asked > mostRequests) throw new GitHubUnreachable('within the requests one use makes');
  };
  const get = (path: string, accept?: string) => {
    count();
    return api(settings, token, path, { accept, signal });
  };
  const paged = async (path: string) => {
    count();
    const answer = await answerOf(settings, token, path, { signal });
    if (answer === 'unchanged') throw new GitHubUnreachable('as it documents');
    return { body: answer.body, next: answer.next };
  };
  return Object.defineProperty(Object.assign(get, { paged }), 'left', { get: () => Math.max(0, mostRequests - asked) }) as Asking;
}

/**
 * The repositories the person can choose: those of every installation of the app they can see, as
 * GitHub lists them, which are the ones the app was installed on that they can read. Cut when there
 * are more than one use lists.
 */
async function repositoriesOf(get: Asking): Promise<{ places: { resource: string; name: string }[]; cut: boolean }> {
  const installations = await everyPage(get, ['/user/installations'], 'installations');
  if (installations.entries.some((installation) => typeof installation.id !== 'number')) throw new GitHubUnreachable('as it documents');
  const repositories = await everyPage(get, installations.entries.map((installation) => `/user/installations/${installation.id}/repositories`), 'repositories');
  const found = new Map<string, string>();
  for (const one of repositories.entries) {
    if (typeof one.id !== 'number' || typeof one.full_name !== 'string') throw new GitHubUnreachable('as it documents');
    found.set(String(one.id), one.full_name);
  }
  return { places: [...found].map(([resource, name]) => ({ resource, name })), cut: installations.cut || repositories.cut };
}

/**
 * The one repository asked for, if the person can choose it, without listing them all. GitHub shows
 * a person's token a private repository only where the app was installed and they can read it, so
 * its answer says both; a public one any token reads, so it's looked for among those listed.
 */
async function oneOf(get: Asking, resource: string): Promise<{ resource: string; name: string }[]> {
  if (!/^\d{1,20}$/.test(resource)) return [];
  let body: Record<string, unknown> | undefined;
  try {
    body = (await get(`/repositories/${resource}`)) as Record<string, unknown> | undefined;
  } catch (error) {
    if (error instanceof GitHubRefused && error.code === 'not_found') return [];
    throw error;
  }
  if (body?.id !== Number(resource) || typeof body.full_name !== 'string' || typeof body.private !== 'boolean') throw new GitHubUnreachable('as it documents');
  if (body.private) return [{ resource, name: body.full_name }];
  return (await repositoriesOf(get)).places.filter((place) => place.resource === resource);
}

/**
 * Every page of some of GitHub's lists, 100 a page: the first of each, then the rest, by how many
 * GitHub says each has, at most four at once, for as long as the use has requests left. Cut when it
 * ran out first.
 */
async function everyPage(get: Asking, lists: string[], field: string): Promise<{ entries: Record<string, unknown>[]; cut: boolean }> {
  const page = async (path: string, number: number) => {
    const body = (await get(`${path}?per_page=${pageSize}&page=${number}`)) as Record<string, unknown> | undefined;
    const listed = body?.[field];
    const total = body?.total_count;
    if (!Array.isArray(listed) || !Number.isSafeInteger(total) || (total as number) < 0 || listed.some((one) => typeof one !== 'object' || one === null)) {
      throw new GitHubUnreachable('as it documents');
    }
    return { listed: listed as Record<string, unknown>[], pages: Math.ceil((total as number) / pageSize) };
  };
  const firsts = await atOnce(lists.slice(0, get.left).map((path) => () => page(path, 1)));
  const rest = firsts.flatMap((first, index) => Array.from({ length: Math.max(0, Math.min(first.pages - 1, mostRequests)) }, (_, more) => [lists[index], more + 2] as const));
  const after = await atOnce(rest.slice(0, get.left).map(([path, number]) => () => page(path, number)));
  return { entries: [...firsts, ...after].flatMap((one) => one.listed), cut: firsts.length < lists.length || after.length < rest.length };
}

/** What each of these gives, in their order, running at most four at once, and none more once one failed. */
async function atOnce<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
  const given: T[] = [];
  let next = 0;
  let failed = false;
  const runner = async () => {
    while (next < tasks.length && !failed) {
      const index = next++;
      try {
        given[index] = await tasks[index]();
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(mostAtOnce, tasks.length) }, runner));
  return given;
}

/** What a connection's repository is held as: the connection's own, so two people who connect the same repository each load it. */
const heldAs = (access: Access) => `${access.connection} ${repositoryOf(access)}`;

/**
 * Which of the repository's own guidance files it has at its root, as it is now: from what's held of
 * it for the connection, as the search just before found it, without asking GitHub; or else, as when
 * it's added or too large to search, from the list of its root on the default branch, one request,
 * and one more for each guidance file it lists, read to count it as a search would: only a text file
 * Homing reads, never a folder, a link or a submodule, which GitHub's list of a folder calls a file,
 * one over 1 MB or one the never-read rule keeps out. A repository without commits has none.
 */
async function guidanceOf(settings: GitHubSettings, memory: Memory, access: Access): Promise<string[]> {
  const held = memory.get(heldAs(access));
  if (held && !('tooMuch' in held.texts)) return guidanceIn(held.texts);
  const get = asking(settings, await access.token(), access.signal);
  const repo = repositoryOf(access);
  const at = async (path: string) => {
    try {
      return contentsOf(await get(`/repositories/${repo}/contents/${path}`, objectType), path);
    } catch (error) {
      if (error instanceof GitHubRefused && (error.code === 'not_found' || error.code === 'empty')) return undefined;
      throw error;
    }
  };
  const root = await at('');
  if (!root) return [];
  if (root.type !== 'folder') throw new GitHubUnreachable('as it documents');
  const listed = guidanceFiles.filter((name) => root.entries.some((entry) => entry.path === name && !entry.folder));
  const read = await atOnce(
    listed.map((name) => async () => {
      const contents = await at(name);
      return contents !== undefined && isGuidance(name, contents);
    }),
  );
  return listed.filter((_, n) => read[n]);
}

/**
 * The newest commit on the default branch now, as a search asks for it, with the ETag of what's held
 * for the connection, so an unchanged one is a 304, which costs nothing. Undefined for a repository
 * without commits.
 */
async function headNow(settings: GitHubSettings, memory: Memory, access: Access, token: string): Promise<string | undefined> {
  const held = memory.get(heldAs(access));
  const head = await headOf(settings, token, repositoryOf(access), access.signal, held?.etag ?? undefined);
  if (head === 'empty') return undefined;
  // Unchanged is only ever the answer to what Homing held.
  if (head === 'unchanged') return held!.commit;
  if (held?.commit === head.sha) held.etag = head.etag;
  return head.sha;
}

/**
 * The files of a repository that match words, best first, at most so many, and how many more match,
 * as the person reads it now: GitHub is asked for the newest commit every time, with the person's own
 * token, and Homing searches the text it holds of the repository for this connection at that commit,
 * or loads it first, once, from that commit's archive. A load the search stops waiting for goes on,
 * so the next search finds it. Nothing is answered from memory when GitHub can't be asked, and once
 * GitHub no longer lets the person read the repository, what's held of it goes.
 */
async function searchFiles(settings: GitHubSettings, memory: Memory, access: Access, words: string, most: number): Promise<{ found: Found[]; more?: number }> {
  const repo = repositoryOf(access);
  const key = heldAs(access);
  const token = await access.token();
  const held = memory.get(key);
  let loaded: { texts: Texts; commit: string };
  try {
    const head = await headOf(settings, token, repo, access.signal, held?.etag ?? undefined);
    if (head === 'empty') return { found: [] };
    if (held && (head === 'unchanged' || head.sha === held.commit)) {
      if (head !== 'unchanged') held.etag = head.etag;
      loaded = held;
    } else if (head !== 'unchanged') {
      const { sha, etag } = head;
      loaded = await waited(memory.load(key, sha, etag, (signal) => archiveTexts(settings, token, repo, sha, signal)), access.signal);
    } else {
      // Unchanged is only ever the answer to what Homing held.
      throw new GitHubUnreachable('as it documents');
    }
  } catch (error) {
    if (error instanceof GitHubRefused && (error.code === 'not_shown' || error.code === 'forbidden')) memory.forget(key);
    throw error;
  }
  if ('tooMuch' in loaded.texts) throw new TooLarge(loaded.texts.tooMuch);
  const { found, more } = filesMatching(loaded.texts, loaded.commit, words, most);
  return more ? { found, more } : { found };
}

/** A repository Homing doesn't search by words, and what it holds too much of. */
class TooLarge extends Error {
  override name = 'TooLarge';
  readonly tooMuch: TooMuch;
  constructor(tooMuch: TooMuch) {
    super(`GitHub: too much ${tooMuch} to search`);
    this.tooMuch = tooMuch;
  }
}

/**
 * The newest commit on the default branch, as a search asks for it: with the ETag GitHub gave for it
 * last time, when Homing holds the repository, so an unchanged one is a 304. Its id and ETag,
 * unchanged, or empty for a repository without commits.
 */
async function headOf(settings: GitHubSettings, token: string, repo: string, signal: AbortSignal, etag?: string): Promise<{ sha: string; etag: string | null } | 'unchanged' | 'empty'> {
  let answer: Awaited<ReturnType<typeof answerOf>>;
  try {
    answer = await answerOf(settings, token, `/repositories/${repo}/commits?per_page=1`, { signal, etag });
  } catch (error) {
    if (error instanceof GitHubRefused && error.code === 'empty') return 'empty';
    if (error instanceof GitHubRefused && error.code === 'not_found') throw new GitHubRefused('not_shown');
    throw error;
  }
  return answer === 'unchanged' ? answer : { sha: newestIn(answer.body).sha, etag: answer.etag };
}

/** A repository's text files at a commit, from its archive, or what it holds too much of when that's more than Homing searches. A damaged archive is no answer. */
async function archiveTexts(settings: GitHubSettings, token: string, repo: string, commit: string, signal: AbortSignal): Promise<Texts> {
  const zip = await archiveOf(settings, token, repo, commit, signal);
  if (zip === 'too large') return { tooMuch: 'archive' };
  try {
    return await textsIn(zip, signal);
  } catch (error) {
    if (!(error instanceof ZipRefused)) throw error;
    throw new GitHubUnreachable('as it documents');
  }
}

/**
 * A repository's archive at a commit, as a zip in the parts it arrived in, at most 32 MB, or too
 * large: GitHub's zipball, a redirect to a link that works for five minutes, followed only to the
 * archive host from settings, and without the person's token, since the link carries one of its own.
 * Nor is the link logged, or anything it's in.
 */
async function archiveOf(settings: GitHubSettings, token: string, repo: string, commit: string, signal: AbortSignal): Promise<Uint8Array[] | 'too large'> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(new URL(`/repositories/${repo}/zipball/${commit}`, settings.api), {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': userAgent },
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(requestTime)]),
    });
    text = await response.text();
  } catch {
    throw new GitHubUnreachable('in time');
  }
  if (response.status !== 302) throw response.status < 400 ? new GitHubUnreachable('as it documents') : refusalOf(response, jsonIn(text));
  let link: URL;
  try {
    link = new URL(response.headers.get('location') ?? '');
  } catch {
    throw new GitHubUnreachable('as it documents');
  }
  if (link.origin !== new URL(settings.archives).origin) throw new GitHubRefused('foreign_redirect');
  let archive: Response;
  try {
    archive = await fetch(link, { headers: { 'user-agent': userAgent }, redirect: 'error', signal });
  } catch {
    throw new GitHubUnreachable('in time');
  }
  if (!archive.ok || !archive.body) {
    await archive.body?.cancel().catch(() => {});
    throw new GitHubUnreachable('for now');
  }
  if (Number(archive.headers.get('content-length')) > archiveMost) {
    await archive.body.cancel().catch(() => {});
    return 'too large';
  }
  // Kept as they came, never copied into one, so the archive is in memory once.
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const part of archive.body) {
      size += part.length;
      // Leaving the loop stops the download.
      if (size > archiveMost) return 'too large';
      parts.push(part);
    }
  } catch {
    throw new GitHubUnreachable('in time');
  }
  return parts;
}

/** What a load gives, for as long as a use waits for it: one that stops waiting leaves it under way, and is told GitHub didn't answer in time. */
function waited<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new GitHubUnreachable('in time'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', stop);
        reject(error);
      },
    );
  });
}

/** The media type that gives a file's contents as an object, and a folder as one with its entries. */
const objectType = 'application/vnd.github.object+json';

/**
 * A file or folder in a repository by its id: as it is now, on the default branch, read at its
 * newest commit, or pinned to a commit. A name Homing never reads is never asked for. A path that
 * isn't there gives undefined, as does a repository without commits; a repository GitHub no longer
 * shows the person is refused as not allowed, told apart by GitHub's answer to the newest commit. At
 * a commit, GitHub answers a commit it no longer keeps as it does a missing path, so one more request,
 * for the commit, tells the three apart. A commit GitHub gives for the repository may be on any of its
 * branches, or in a fork, which it gives all the same, so one of its own guidance files pinned to a
 * commit is its guidance only when that's the newest on the default branch, as headNow tells.
 */
async function readAt(get: Asking, repo: string, id: string, headNow: () => Promise<string | undefined>): Promise<Item | 'withheld' | 'not kept' | undefined> {
  const named = pathOf(id);
  if (!named) return undefined;
  if (neverRead(named.path.slice(named.path.lastIndexOf('/') + 1))) return 'withheld';
  const newest = named.commit ? undefined : await newestOf(get, repo);
  const commit = named.commit ?? newest?.sha;
  if (!commit) return undefined;
  let body: unknown;
  try {
    body = await get(`/repositories/${repo}/contents${named.path ? `/${pathId(named.path)}` : ''}?ref=${commit}`, objectType);
  } catch (error) {
    if (!(error instanceof GitHubRefused && error.code === 'not_found')) throw error;
    if (named.commit && !(await kept(get, repo, named.commit))) return 'not kept';
    return undefined;
  }
  // Without an answer, it's read as outside text like any other.
  const current = named.commit !== undefined && guidanceFiles.includes(named.path) && (await headNow().catch(() => undefined)) === named.commit;
  return itemOf({ path: named.path, commit, ...(newest && { newest: { at: newest.at } }), ...(current && { current }) }, contentsOf(body, named.path));
}

/** A commit by its whole id, with its message and each file's change, or not kept when GitHub doesn't keep it, or never had it. */
async function readCommit(get: Asking, repo: string, sha: string): Promise<Item | 'not kept'> {
  const commit = await commitAt(get, repo, sha);
  return commit === 'not kept' ? commit : commitItem(commit, 'GitHub');
}

/** The media type GitHub answers a commit with its whole id alone in, as text: the least it gives of one. */
const shaType = 'application/vnd.github.sha';

/**
 * Whether GitHub keeps a commit, asked for its id alone, the least it answers, with the same status
 * as the whole commit: a 422 for a commit it doesn't keep, or never had, and a 409 in a repository
 * without commits. A repository it no longer shows the person is a 404, refused as not allowed.
 */
async function kept(get: Asking, repo: string, sha: string): Promise<boolean> {
  let body: unknown;
  try {
    body = await get(`/repositories/${repo}/commits/${sha}`, shaType);
  } catch (error) {
    if (error instanceof GitHubRefused && (error.code === 'http_422' || error.code === 'empty')) return false;
    if (error instanceof GitHubRefused && error.code === 'not_found') throw new GitHubRefused('not_shown');
    throw error;
  }
  if (body !== sha) throw new GitHubUnreachable('as it documents');
  return true;
}

/**
 * A commit by its whole id, as GitHub gives it, from any branch or a fork, with the files it changed,
 * which it gives 300 at once, saying when there are more, or not kept: GitHub answers a commit it
 * doesn't keep with a 422, and in a repository without commits with a 409. A repository it no longer
 * shows the person is a 404, refused as not allowed.
 */
async function commitAt(get: Asking, repo: string, sha: string): Promise<Commit | 'not kept'> {
  let answer: { body: unknown; next: boolean };
  try {
    answer = await get.paged(`/repositories/${repo}/commits/${sha}`);
  } catch (error) {
    if (error instanceof GitHubRefused && (error.code === 'http_422' || error.code === 'empty')) return 'not kept';
    if (error instanceof GitHubRefused && error.code === 'not_found') throw new GitHubRefused('not_shown');
    throw error;
  }
  const commit = commitIn(answer.body);
  if (commit.sha !== sha) throw new GitHubUnreachable('as it documents');
  return { ...commit, files: changedIn((answer.body as Record<string, unknown>).files), moreFiles: answer.next };
}

/**
 * A commit as GitHub lists it: its id, its message as Homing shows it, the name its author gave,
 * never their address, which Homing never takes, when it was committed, by the committer's date, and
 * how many parents it has. Anything else is no answer.
 */
function commitIn(entry: unknown): Commit {
  const one = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
  const inner = (typeof one.commit === 'object' && one.commit !== null ? one.commit : {}) as Record<string, unknown>;
  const committer = inner.committer as Record<string, unknown> | null | undefined;
  const author = inner.author as Record<string, unknown> | null | undefined;
  const at = new Date(String(committer?.date));
  if (typeof one.sha !== 'string' || !/^[0-9a-f]{40}$/.test(one.sha) || typeof inner.message !== 'string' || Number.isNaN(at.getTime()) || !Array.isArray(one.parents)) {
    throw new GitHubUnreachable('as it documents');
  }
  return { sha: one.sha, message: messageShown(inner.message), author: typeof author?.name === 'string' ? author.name : null, at, parents: one.parents.length, files: [], moreFiles: false };
}

/**
 * The files a commit changed, as GitHub gives them: each by its path, the one before, for one renamed
 * or copied, how, how many of its lines changed, and its lines as a patch, where GitHub gives them,
 * which it doesn't for a change of no lines, such as a rename alone, a mode, an empty file or one
 * that isn't text, nor for a change too large to show.
 */
function changedIn(files: unknown): Changed[] {
  const bad = () => new GitHubUnreachable('as it documents');
  if (!Array.isArray(files)) throw bad();
  return files.map((file: Record<string, unknown> | null): Changed => {
    const { filename: path, status, previous_filename: before, changes: lines, patch } = file ?? {};
    if (typeof path !== 'string' || typeof status !== 'string' || (before !== undefined && typeof before !== 'string') || typeof lines !== 'number' || (patch !== undefined && typeof patch !== 'string')) throw bad();
    const how = (['added', 'removed', 'modified', 'renamed', 'copied'] as const).find((one) => one === status) ?? 'changed';
    return { path, how, lines, ...(before !== undefined && { before }), ...(patch !== undefined && { patch }) };
  });
}

/** How many commits a list by days shows at once at most, since each takes a request for the files it changed, and how many pages of commits it reads at most. */
const commitsShown = 30;
const commitPages = 3;

/**
 * The commits on the default branch from one moment until another, newest first, as a list by days
 * shows them (`shownBetween`), with words only those whose message or author has every one, each with
 * the files it changed. GitHub's since and until take the committer's date and both ends, as git's
 * do, which its documentation doesn't say but its answers show, and a commit's date is a whole
 * second, so Homing asks from the first whole second of the window to the last, and keeps, itself,
 * the commits whose committer's date is within, as it shows and cuts them. It reads pages of 100, up
 * to three, until as many as it shows are in seconds it got through, then asks for each commit shown,
 * at most 30, so at most 33 requests in all. A commit a page repeats, as when a push moved the pages
 * meanwhile, counts once. When three pages get through no second, all of them in one, it shows the
 * first of that second, partly, and goes on before it. GitHub lists commits as git's log does, newest
 * first unless a clock was wrong or a history rewritten: a page out of that order is read on from, and
 * when the pages don't reach the end, the list may leave some out, which it says. A repository without
 * commits is empty.
 */
async function commitsBetween(get: Asking, repo: string, window: { from: Date; until: Date; most: number }, words?: string): Promise<Dated> {
  const most = Math.max(1, Math.min(window.most, commitsShown));
  const iso = (at: number) => new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const second = (at: Date) => Math.floor(at.getTime() / 1000) * 1000;
  const since = iso(Math.ceil(window.from.getTime() / 1000) * 1000);
  const until = iso(Math.ceil(window.until.getTime() / 1000) * 1000 - 1000);
  const listed: Commit[] = [];
  const seen = new Set<string>();
  let ended = false;
  // The whole second the list got back to: from, once GitHub listed every commit then, or else just after the last one it listed, whose second may go on.
  const reached = () => (ended || !listed.length ? window.from : new Date(second(listed.at(-1)!.at) + 1000));
  const within = () =>
    listed
      .filter((one) => one.at >= window.from && one.at < window.until && (words === undefined || commitHas(one, words)))
      .sort((a, b) => b.at.getTime() - a.at.getTime());
  const ordered = () => listed.every((one, index) => index === 0 || one.at <= listed[index - 1].at);
  for (let page = 1; page <= commitPages; page++) {
    let body: unknown;
    try {
      body = await get(`/repositories/${repo}/commits?since=${since}&until=${until}&per_page=${pageSize}&page=${page}`);
    } catch (error) {
      if (error instanceof GitHubRefused && error.code === 'empty') return { found: [], through: window.from, empty: true };
      if (error instanceof GitHubRefused && error.code === 'not_found') throw new GitHubRefused('not_shown');
      throw error;
    }
    if (!Array.isArray(body)) throw new GitHubUnreachable('as it documents');
    for (const one of body.map(commitIn)) if (!seen.has(one.sha) && seen.add(one.sha)) listed.push(one);
    ended = body.length < pageSize;
    if (ended || (ordered() && within().filter((one) => one.at >= reached()).length >= most)) break;
  }
  // Three pages all in one second, which goes on: the first of it, partly, so the list goes on before it.
  const crowded = !ended && listed.every((one) => second(one.at) === second(listed[0].at));
  const { shown, through, partly } = crowded ? { shown: within().slice(0, most), through: new Date(second(listed[0].at)), partly: true } : shownBetween(within(), { reached: reached(), most });
  const read = await atOnce(shown.map((one) => () => commitAt(get, repo, one.sha)));
  // A commit just listed that GitHub doesn't keep is no answer: the history was rewritten meanwhile.
  if (read.some((one) => one === 'not kept')) throw new GitHubUnreachable('for now');
  const unordered = !ended && !ordered();
  return { found: (read as Commit[]).map(commitFound), through, ...(partly && { partly }), ...(unordered && { unordered }) };
}

/** The newest commit on the repository's default branch, or undefined for a repository without any. */
async function newestOf(get: Asking, repo: string): Promise<{ sha: string; at: Date } | undefined> {
  let body: unknown;
  try {
    body = await get(`/repositories/${repo}/commits?per_page=1`);
  } catch (error) {
    if (error instanceof GitHubRefused && error.code === 'empty') return undefined;
    if (error instanceof GitHubRefused && error.code === 'not_found') throw new GitHubRefused('not_shown');
    throw error;
  }
  return newestIn(body);
}

/** The newest commit, as GitHub lists the commits on the default branch, one a page. */
function newestIn(body: unknown): { sha: string; at: Date } {
  const [commit] = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
  const sha = commit?.sha;
  const at = new Date(String(((commit?.commit as Record<string, unknown> | undefined)?.committer as Record<string, unknown> | undefined)?.date));
  // An empty list is no answer: GitHub answers a repository without commits otherwise.
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha) || Number.isNaN(at.getTime())) throw new GitHubUnreachable('as it documents');
  return { sha, at };
}

/** How many entries of a folder GitHub gives at most, without saying when there are more. */
const folderMost = 1_000;

/**
 * What GitHub gave for a path, as repository.ts takes it. A symbolic link to a file in the
 * repository GitHub follows, giving the link's own name, path and id with the content of the file it
 * points to; Homing doesn't follow it. It tells by the id, which names the bytes: a file whose bytes
 * aren't what its id names, or at another path than asked for, is a link GitHub followed. Anything
 * cut short, such as a file's content shorter than its size, or not as GitHub documents it, is no
 * answer. A folder with as many entries as GitHub gives may have more.
 */
function contentsOf(body: unknown, path: string): Contents {
  const contents = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const bad = () => new GitHubUnreachable('as it documents');
  switch (contents.type) {
    case 'file': {
      const { name, size, encoding, content, sha } = contents;
      if (typeof name !== 'string' || typeof contents.path !== 'string' || typeof size !== 'number' || typeof content !== 'string' || typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw bad();
      if (contents.path !== path) return { type: 'link' };
      // Larger than GitHub gives, it gives the file without its content.
      if (encoding === 'none') return { type: 'file', name, size, bytes: null };
      if (encoding !== 'base64') throw bad();
      const bytes = Buffer.from(content, 'base64');
      if (bytes.length !== size) throw bad();
      if (blobId(bytes) !== sha) return { type: 'link' };
      return { type: 'file', name, size, bytes };
    }
    case 'dir': {
      const within = path ? `${path}/` : '';
      const entries = Array.isArray(contents.entries) ? (contents.entries as Record<string, unknown>[]) : undefined;
      if (!entries || entries.some((entry) => typeof entry?.path !== 'string' || typeof entry.type !== 'string' || !entry.path.startsWith(within) || entry.path.slice(within.length).includes('/'))) throw bad();
      return { type: 'folder', entries: entries.map((entry) => ({ path: entry.path as string, folder: entry.type === 'dir' })), ...(entries.length >= folderMost && { most: folderMost }) };
    }
    case 'symlink':
      return { type: 'link' };
    case 'submodule':
      return { type: 'submodule' };
    default:
      throw bad();
  }
}

/** The id git gives these bytes as a file: SHA-1 of "blob", their length, a NUL and the bytes. */
function blobId(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/** How Homing names itself to GitHub, which asks every client to. */
const userAgent = 'Homing';

/**
 * Calls GitHub's REST API with the person's token, at a path, following a redirect only within the
 * API, as when a repository moved, so the token never goes anywhere else. An answer that isn't JSON,
 * but for a commit's id asked for as text, is no answer, and so is a refusal that isn't GitHub's own,
 * with its message and where it's documented, such as a page from something in between: never "not
 * there". When GitHub limits how often Homing may ask, it says until when, which Homing passes on; a
 * 403 that isn't that is GitHub keeping something from the person.
 */
async function api(settings: GitHubSettings, token: string, path: string, options: { accept?: string; signal: AbortSignal }): Promise<unknown> {
  const answer = await answerOf(settings, token, path, options);
  if (answer === 'unchanged') throw new GitHubUnreachable('as it documents');
  return answer.body;
}

/**
 * GitHub's answer, as `api` takes it, with its ETag and whether its Link header names a next page; or,
 * asked with the ETag of an answer before, that nothing changed since: a 304, which GitHub doesn't
 * count against the person's requests.
 */
async function answerOf(
  settings: GitHubSettings,
  token: string,
  path: string,
  { accept = 'application/vnd.github+json', signal, etag }: { accept?: string; signal: AbortSignal; etag?: string },
): Promise<{ body: unknown; etag: string | null; next: boolean } | 'unchanged'> {
  let url = new URL(path, settings.api);
  for (let hops = 0; ; hops++) {
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        headers: { authorization: `Bearer ${token}`, accept, 'x-github-api-version': '2022-11-28', 'user-agent': userAgent, ...(etag && { 'if-none-match': etag }) },
        redirect: 'manual',
        signal: AbortSignal.any([signal, AbortSignal.timeout(requestTime)]),
      });
      text = await response.text();
    } catch {
      throw new GitHubUnreachable('in time');
    }
    if (etag && response.status === 304) return 'unchanged';
    if ([301, 302, 307, 308].includes(response.status)) {
      const to = new URL(response.headers.get('location') ?? '', url);
      if (to.origin !== new URL(settings.api).origin || hops >= 2) throw new GitHubRefused('foreign_redirect');
      url = to;
      continue;
    }
    // Asked for a commit's id alone, GitHub answers with it as text.
    const body = response.ok && accept === shaType ? text : jsonIn(text);
    if (response.ok) {
      if (body === undefined) throw new GitHubUnreachable('as it documents');
      return { body, etag: response.headers.get('etag'), next: /<[^>]*>\s*;\s*rel="next"/.test(response.headers.get('link') ?? '') };
    }
    throw refusalOf(response, body);
  }
}

/** What GitHub's refusal means, by its status and its answer, as `api` says. */
function refusalOf(response: Response, body: unknown): Error {
  const wait = waitOf(response.headers);
  const limited = /rate limit/i.test(String((body as { message?: unknown } | undefined)?.message ?? ''));
  if (response.status === 429 || response.status >= 500 || (response.status === 403 && (wait !== undefined || limited))) return new GitHubUnreachable('for now', wait);
  const refusal = body as { message?: unknown; documentation_url?: unknown } | undefined;
  if (typeof refusal?.message !== 'string' || typeof refusal.documentation_url !== 'string') return new GitHubUnreachable('as it documents');
  if (response.status === 401) return new GitHubRefused('http_401');
  if (response.status === 404) return new GitHubRefused('not_found');
  // A repository without commits.
  if (response.status === 409) return new GitHubRefused('empty');
  if (response.status === 403) return new GitHubRefused('forbidden');
  return new GitHubRefused(`http_${response.status}`);
}

/** How many seconds GitHub asked Homing to wait, by retry-after, or until its limit resets once no requests are left, at most an hour. */
function waitOf(headers: Headers): number | undefined {
  const retry = Number(headers.get('retry-after'));
  const reset = headers.get('x-ratelimit-remaining') === '0' ? Number(headers.get('x-ratelimit-reset')) - Math.floor(Date.now() / 1000) : NaN;
  const wait = retry > 0 ? retry : reset;
  return Number.isFinite(wait) ? Math.min(Math.max(1, Math.ceil(wait)), 3600) : undefined;
}

/** JSON, or undefined for anything else, such as an answer cut short. */
function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Who the account is, as GitHub says: its numeric id, its login and its name. */
async function whoIs(settings: GitHubSettings, access: string): Promise<{ id: number; login: string; name: string | null }> {
  const user = (await api(settings, access, '/user', { signal: AbortSignal.timeout(requestTime) })) as Record<string, unknown> | undefined;
  if (typeof user?.id !== 'number' || typeof user.login !== 'string' || !user.login) throw new GitHubUnreachable('as it documents');
  return { id: user.id, login: user.login, name: typeof user.name === 'string' && user.name.trim() ? user.name.trim() : null };
}

/**
 * Calls GitHub's token endpoint as the app, with its client secret. GitHub says why it refused in its
 * answer, even with a 200. Its answer is never logged, and nor is the request.
 */
async function token(settings: GitHubSettings, body: Record<string, string>): Promise<Tokens> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(new URL('/login/oauth/access_token', settings.login), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': userAgent },
      body: new URLSearchParams({ client_id: settings.clientId, client_secret: settings.secret, ...body }),
      signal: AbortSignal.timeout(requestTime),
    });
    text = await response.text();
  } catch {
    throw new GitHubUnreachable('signing in');
  }
  if (response.status >= 500 || response.status === 429) throw new GitHubUnreachable('signing in');
  const answer = jsonIn(text) as Record<string, unknown> | undefined;
  if (typeof answer?.error === 'string') throw new GitHubRefused(answer.error);
  if (!response.ok) throw new GitHubRefused(`http_${response.status}`);
  const { access_token: access, refresh_token: refresh, expires_in: seconds } = answer ?? {};
  if (typeof access !== 'string' || !access) throw new GitHubUnreachable('signing in');
  // A token that never expires comes without a refresh token, from an app whose owner turned that off.
  if (typeof refresh !== 'string' || !refresh || typeof seconds !== 'number' || seconds <= 0) throw new GitHubRefused('expiring_tokens_off');
  return { access, refresh, expiresAt: new Date(Date.now() + seconds * 1000) };
}
