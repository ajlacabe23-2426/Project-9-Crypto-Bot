import {join} from 'node:path';
import {homedir} from 'node:os';
import {lstatSync} from 'node:fs';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {observePaper} from '../src/crypto-paper-observer.mjs';

try {
  process.umask(0o077);
  assertPatchedNodeRuntime();
  const [mode,commit,...rest] = process.argv.slice(2);
  if (process.getuid() === 0 || rest.length || !['init','tick','status'].includes(mode) ||
      !/^[a-f0-9]{40}$/.test(commit)) throw Error('Use the unprivileged paper.sh wrapper');
  const dir = join(homedir(),'.project9-crypto-paper');
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077))
    throw Error('Private state directory required');
  const result = await observePaper({file:join(dir,'journal.sqlite'),commit,mode});
  console.log(JSON.stringify(result,null,2));
} catch (err) {
  console.error('Paper check failed:',err.message);
  process.exitCode = 1;
}
