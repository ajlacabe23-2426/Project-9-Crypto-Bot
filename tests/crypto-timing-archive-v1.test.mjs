import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,realpathSync,symlinkSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {archiveWindows} from '../scripts/crypto-timing-review-v1.mjs';
import {digest} from '../src/crypto-intraday-v1.mjs';

const make=String.raw`
import datetime,sys,zipfile
end=int(datetime.datetime(2026,10,1,tzinfo=datetime.timezone.utc).timestamp())
with zipfile.ZipFile(sys.argv[1],'w',compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr('../must-never-extract','unrelated')
    for m in (15,60,1440):
        start=end-(270 if m==1440 else 180)*86400
        data=''.join(f'{t},100,101,99,100,1.0e-02,{m//15}\n' for t in range(start,end,m*60))
        for pair in ['ADA','XBT','ETH','LINK','LTC','SOL','XRP']:
            s=data
            if pair=='LTC' and m==15 and sys.argv[2]=='gap':
                s=s[s.index('\n')+1:]
            if pair=='LTC' and m==15 and sys.argv[2]=='nan':
                s=s.replace(',101,',',NaN,',1)
            z.writestr(f'data/{pair}USD_{m}.csv',s)
`;
test('streamed ZIP checks ownership, validates native 15m data and falls back only on coverage',t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'timing-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'synthetic.zip');
  const run=(name,opts=['--confirm-permitted'])=>spawnSync('python3',
    ['-I','scripts/crypto-timing-archive-v1.py','--archive',name,...opts],
    {encoding:'utf8',maxBuffer:32*1024*1024});
  for(const mode of ['good','gap','nan']){
    const build=spawnSync('python3',['-I','-c',make,path,mode],{encoding:'utf8'});
    assert.equal(build.status,0,build.stderr);
    const before=digest(readFileSync(path));
    const r=run(path);
    if(mode==='nan'){
      assert.equal(r.status,1);
      assert.equal(r.stdout,'');
      assert.ok(!r.stderr.includes(path));
    }else{
      assert.equal(r.status,0,r.stderr);
      const [a,b]=archiveWindows(JSON.parse(r.stdout));
      assert.equal(a.minutes,mode==='gap'?60:15);
      assert.equal(b.minutes,a.minutes);
    }
    assert.equal(before,digest(readFileSync(path)));
    assert.deepEqual(readdirSync(dir),['synthetic.zip']);
  }
  assert.notEqual(run(path,[]).status,0);
  symlinkSync(path,join(dir,'link'));
  assert.equal(run(join(dir,'link')).status,1);
});
