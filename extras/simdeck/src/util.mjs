import {execFile, spawn} from 'node:child_process';
import {existsSync, mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = join(homedir(), '.local/state/simdeck');
export const PORT = Number(process.env.SIMDECK_PORT ?? 4717);
export const BASE_URL = `http://127.0.0.1:${PORT}`;
mkdirSync(DATA_DIR, {recursive: true});

export const SDK =
  process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk');
export const ADB = join(SDK, 'platform-tools/adb');
export const EMULATOR = join(SDK, 'emulator/emulator');
export const SCRCPY_SERVER = [
  '/opt/homebrew/share/scrcpy/scrcpy-server',
  '/usr/local/share/scrcpy/scrcpy-server',
].find(existsSync);

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export const run = (cmd, args, {timeout = 20_000, buffer = false, cwd, env} = {}) =>
  new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        timeout,
        cwd,
        env,
        maxBuffer: 64 * 1024 * 1024,
        encoding: buffer ? 'buffer' : 'utf8',
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const detail = String(stderr).trim() || String(stdout).trim();
        reject(new Error(`${cmd} ${args.join(' ')}: ${detail || error.message}`));
      },
    );
  });

export const eachLine = (stream, onLine) => {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const line of lines) if (line) onLine(line);
  });
};

/** Runs a program for as long as the owner lives, restarting it when it dies. */
export const keepAlive = (cmd, args, onLine) => {
  let child;
  let stopped = false;
  const start = () => {
    child = spawn(cmd, args, {stdio: ['ignore', 'pipe', 'ignore']});
    eachLine(child.stdout, onLine);
    child.on('error', () => {});
    child.on('close', () => !stopped && setTimeout(() => !stopped && start(), 1000));
  };
  start();
  return () => {
    stopped = true;
    child.kill();
  };
};

/** Opens a server in Expo's development client, skipping the welcome sheet that would cover the app. */
export const devClientLink = (scheme, server) =>
  `${scheme}://expo-development-client/?url=${encodeURIComponent(server)}&__expo_disable_onboarding=1&__expo_disable_auto_launch=1&__expo_disable_fab=1`;

export const median = values => {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export const MB = 1024 * 1024;
