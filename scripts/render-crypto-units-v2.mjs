/** Print only. An operator must review and install the four units separately. */
import {pathToFileURL} from 'node:url';
export function render(kind,paths){
  const [code,node,trial,daily,data,health]=paths;
  if(!['risk.service','risk.timer','health.service','health.timer'].includes(kind)||
    paths.length!==6||new Set(paths).size!==6||paths.some(x=>!/^[/]home[/]botadmin[/][.a-zA-Z0-9_/-]+$/.test(x)||
      x.split('/').some(v=>v==='..'||v==='.')))throw Error('Invalid unit configuration');
  const risk=kind.startsWith('risk');
  const header='[Unit]\nDescription=Project 9 isolated paper '+kind+'\n';
  if(kind.endsWith('.timer'))return header+'\n[Timer]\nOnCalendar=*-*-* *:'+
    (risk?'02,17,32,47':'01,06,11,16,21,26,31,36,41,46,51,56')+
    ':00 UTC\nPersistent=true\nAccuracySec=1s\n\n[Install]\nWantedBy=timers.target\n';
  const command=risk?'watch-crypto-intraday-v1.mjs --directory '+trial+' --confirm-permitted':
    'crypto-health-v2.mjs --directory '+daily+' --snapshotDirectory '+data+' --trial '+trial+' --health '+health;
  return header+(risk?'StartLimitIntervalSec=600\nStartLimitBurst=3\nAfter=network-online.target\nWants=network-online.target\nOnFailure=project9-health-v2.service\n':'')+
    '\n[Service]\nType=oneshot\nUser=botadmin\nWorkingDirectory='+code+
    '\nExecStart='+node+' '+code+'/scripts/'+command+
    '\nTimeoutStartSec=180\nMemoryMax=640M\nUMask=0077\nNoNewPrivileges=yes\nPrivateTmp=yes\nProtectSystem=strict\nProtectHome=read-only\nReadWritePaths='+
    (risk?trial:health)+'\n'+(risk?'Restart=on-failure\nRestartSec=90s\n':'RestrictAddressFamilies=AF_UNIX\n');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  process.stdout.write(render(process.argv[2],process.argv.slice(3)));
