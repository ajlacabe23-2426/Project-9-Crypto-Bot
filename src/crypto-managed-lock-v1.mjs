/** Opt-in process identity markers. Legacy callers retain empty directory locks. */
import {mkdirSync,rmdirSync,openSync,writeFileSync,closeSync,fsyncSync,unlinkSync,readFileSync,readlinkSync} from 'node:fs';
import {join} from 'node:path';
let managed=false;
export function enableManagedLockMarkers(){if(process.platform!=='linux')throw Error('Managed recovery requires Linux');managed=true;}
function sync(p){const fd=openSync(p,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
export function acquireCycleLock(path){
  mkdirSync(path,{mode:0o700});
  if(!managed)return;
  // Field 22 of /proc/PID/stat, after the final ')' of the comm field.
  const raw=readFileSync('/proc/self/stat','utf8'),start=raw.slice(raw.lastIndexOf(')')+2).split(' ')[19];
  if(!/^\d+$/.test(start))throw Error('Cannot determine process identity');
  const owner={schema:'project9-managed-lock-v1',pid:process.pid,start,pidNamespace:readlinkSync('/proc/self/ns/pid'),boot:readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()};
  const fd=openSync(join(path,'owner.json'),'wx',0o600);
  try{writeFileSync(fd,JSON.stringify(owner)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
  sync(path);
}
export function releaseCycleLock(path){
  if(managed)unlinkSync(join(path,'owner.json'));
  rmdirSync(path);
}
