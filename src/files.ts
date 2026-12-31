// Reading a file someone else made, such as an email's attachment: its bytes in, and its text and
// the pages only an image shows out. Anyone can send one, made to do harm or just very heavy, so each
// is read in a process of its own (file-reader.ts), which can open nothing of Homing's but its code,
// has limited memory and time, and is stopped when it uses them up. Homing itself never looks inside
// the file, and nothing of it reaches a log.

import { fork, type ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The largest file read, in bytes. */
export const fileMost = 20 * 1024 * 1024;

export type FileKind = 'pdf' | 'word' | 'excel' | 'powerpoint' | 'image' | 'text';

export interface FileImage {
  /** The page of a PDF it is, 1-based; undefined for a file that is itself an image. */
  page?: number;
  type: 'image/jpeg' | 'image/png';
  bytes: Uint8Array;
}

/** A page of a PDF to be seen as an image, and where in the text it starts. */
export interface ImagePage {
  page: number;
  at: number;
}

/** What a file says, or why it wasn't read. The text is the same for the same bytes, wherever reading starts. */
export type FileRead =
  | {
      kind: FileKind;
      text: string;
      /** How many pages, slides or sheets it has. */
      parts?: number;
      /** The text stops here though the file goes on. */
      cut?: true;
      /** Every page of a PDF to be seen as an image, whether or not it's in this reading. */
      imagePages?: ImagePage[];
      images: FileImage[];
      /** Where in the text this reading has to end, since pages after it are images not in `images`. */
      until?: number;
    }
  | { refused: 'empty' | 'locked' | 'broken' | 'unsupported' | 'too much' | 'too slow' | 'busy' };

/**
 * How many files are read at once, how long another waits for its turn, and how long reading one may
 * take, in milliseconds; and how much it may hold, in megabytes: in JavaScript, and in all, which
 * Linux sees to.
 */
export const readerLimits = { together: 2, wait: 15_000, time: 20_000, heap: 512, memory: 1024 };

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const inRoot = (path: string) => realpathSync(`${root}/${path}`);

/** What the process may do: read Homing's code and packages, and nothing else on disk, and load the addon that draws. */
export const readerFlags = () => [
  '--permission',
  ...['src', 'node_modules', 'package.json'].map((path) => `--allow-fs-read=${inRoot(path)}`),
  '--allow-addons',
  '--disallow-code-generation-from-strings',
  '--disable-warning=SecurityWarning',
  `--max-old-space-size=${readerLimits.heap}`,
];

/**
 * Reads a file, with the images of the pages that begin within the stretch from the line holding
 * `at`. What it is comes from its bytes, never from its name.
 */
export async function readFile(bytes: Uint8Array, at = 0): Promise<FileRead> {
  if (bytes.length === 0) return { refused: 'empty' };
  if (bytes.length > fileMost) return { refused: 'too much' };
  if (!(await turn())) return { refused: 'busy' };
  try {
    return await inProcess(bytes, at);
  } finally {
    reading--;
    waiting.shift()?.();
  }
}

/**
 * How many files are fetched and read at once, and for one person, and how long another waits for
 * its turn, since Homing holds a file whole from when it's fetched until it's read.
 */
export const fetchLimits = { together: 4, each: 2, wait: 15_000 };

const fetching = new Map<string, number>();
const queue: { person: string; take: () => void }[] = [];
const hasRoom = (person: string) => [...fetching.values()].reduce((sum, count) => sum + count, 0) < fetchLimits.together && (fetching.get(person) ?? 0) < fetchLimits.each;

/** Fetches and reads a file for someone once it's their turn, or says it's busy when that doesn't come in time. Nothing is held while waiting. */
export async function whenRoom<T>(person: string, work: () => Promise<T>): Promise<T | 'busy'> {
  const take = () => void fetching.set(person, (fetching.get(person) ?? 0) + 1);
  if (hasRoom(person)) take();
  else {
    const came = await new Promise<boolean>((resolve) => {
      const one = { person, take: () => (clearTimeout(timer), take(), resolve(true)) };
      const timer = setTimeout(() => (queue.splice(queue.indexOf(one), 1), resolve(false)), fetchLimits.wait);
      queue.push(one);
    });
    if (!came) return 'busy';
  }
  try {
    return await work();
  } finally {
    const left = fetching.get(person)! - 1;
    if (left) fetching.set(person, left);
    else fetching.delete(person);
    // Whoever has waited longest and has room of their own.
    const next = queue.findIndex((one) => hasRoom(one.person));
    if (next >= 0) queue.splice(next, 1)[0].take();
  }
}

let reading = 0;
const waiting: (() => void)[] = [];

/** Waits for a turn to read, and says whether it came in time. */
function turn(): Promise<boolean> {
  if (reading < readerLimits.together) {
    reading++;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const take = () => {
      clearTimeout(timer);
      reading++;
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(take), 1);
      resolve(false);
    }, readerLimits.wait);
    waiting.push(take);
  });
}

/** How the reader starts: from Homing's folder, with nothing of its settings, and nowhere to print, since whatever it would could hold what the file says. */
export const readerSetting = () => ({ cwd: root, env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] as ('ignore' | 'ipc')[] });

/** The processes reading now, which stop when Homing does. */
const running = new Set<ChildProcess>();
process.on('exit', () => running.forEach((child) => child.kill('SIGKILL')));

function inProcess(bytes: Uint8Array, at: number): Promise<FileRead> {
  return new Promise((resolve, reject) => {
    // Started through the shell, which then becomes the reader, for what only it can set: how much
    // processor time it gets, which stops one that hangs after Homing itself was killed, and on
    // Linux, how much memory in all, and that it's the first to go when the machine runs out.
    const limits = [
      `ulimit -t ${Math.ceil(readerLimits.time / 1000) * 4}`,
      `ulimit -d ${readerLimits.memory * 1024} 2>/dev/null`,
      '{ echo 1000 >/proc/self/oom_score_adj; } 2>/dev/null',
      'exec "$0" "$@"',
    ].join('; ');
    const child = fork(inRoot('src/file-reader.ts'), {
      execPath: '/bin/sh',
      execArgv: ['-c', limits, process.execPath, ...readerFlags()],
      ...readerSetting(),
      serialization: 'advanced',
    });
    running.add(child);
    const stop = () => {
      clearTimeout(timer);
      running.delete(child);
      child.kill('SIGKILL');
    };
    const settle = (read: FileRead) => {
      stop();
      resolve(read);
    };
    /** It never got as far as the file, such as when a package is missing, which is Homing's fault. */
    const never = (why: string) => {
      stop();
      reject(new Error(`The process that reads files didn't start: ${why}.`));
    };
    let ready = false;
    const timer = setTimeout(() => settle({ refused: 'too slow' }), readerLimits.time);
    child.on('message', (message) => {
      if (message === 'ready') ready = true;
      else settle(message as FileRead);
    });
    child.once('error', (error: NodeJS.ErrnoException) => (ready ? settle({ refused: 'broken' }) : never(error.code ?? error.name)));
    // Out of memory, Node aborts, and Linux kills. Anything else that ends it is the file's doing too.
    // Its answer can still be on the way when it ends, and comes before the channel closes.
    child.once('exit', (code, signal) => {
      const ended = () => setImmediate(() => {
        if (!ready) never(`it ended with ${signal ?? code}`);
        else settle({ refused: signal === 'SIGABRT' || signal === 'SIGTRAP' || signal === 'SIGKILL' ? 'too much' : 'broken' });
      });
      if (child.connected) child.once('disconnect', ended);
      else ended();
    });
    // It can be gone before it has the file, which its exit says.
    child.send({ bytes, at }, () => {});
  });
}
