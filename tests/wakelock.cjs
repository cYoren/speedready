const assert=require('node:assert/strict'),WakeLock=require('../web/wakelock.js');

function fakeDoc(hidden=false){
  const listeners=new Map();
  return {
    hidden,visibilityState:hidden?'hidden':'visible',
    addEventListener(type,fn){(listeners.get(type)||listeners.set(type,[]).get(type)).push(fn)},
    removeEventListener(type,fn){const a=listeners.get(type)||[];const i=a.indexOf(fn);if(i>=0)a.splice(i,1)},
    fire(type){for(const fn of[...(listeners.get(type)||[])])fn()}
  };
}
function fakeWin(extra={}){
  const listeners=new Map();
  const win={...extra,
    addEventListener(type,fn){(listeners.get(type)||listeners.set(type,[]).get(type)).push(fn)},
    removeEventListener(type,fn){const a=listeners.get(type)||[];const i=a.indexOf(fn);if(i>=0)a.splice(i,1)},
    fire(type){for(const fn of[...(listeners.get(type)||[])])fn()}};
  return win;
}
function clock(){
  let t=1000;return {
    now:()=>t,
    setTimeout:(fn,ms)=>{const h={fn,at:t+ms,cleared:false};handles.push(h);return h},
    clearTimeout:h=>{if(h)h.cleared=true},
    advance(ms){t+=ms;for(const h of [...handles].sort((a,b)=>a.at-b.at))if(!h.cleared&&h.at<=t){h.cleared=true;h.fn()}handles=handles.filter(h=>!h.cleared)},
    handles:[]
  };
}
let handles=[];
const flush=()=>new Promise(r=>setImmediate(r));

(async()=>{
  // 1. Playback holds continuously, pause releases immediately.
  {
    const logs=[],win=fakeWin({AndroidShell:{keepAwake:on=>logs.push(on)}}),doc=fakeDoc(),clk=clock();
    const w=WakeLock.create({window:win,document:doc,now:clk.now,setTimeout:clk.setTimeout,clearTimeout:clk.clearTimeout,idleMs:60000});
    assert.equal(w.kind,'android');assert.equal(w.isHeld(),false);
    w.play();assert.equal(w.isHeld(),true);assert.deepEqual(logs,[true]);
    clk.advance(10*60000);assert.equal(w.isHeld(),true,'playback must not idle out');
    w.pause();assert.equal(w.isHeld(),false);assert.deepEqual(logs,[true,false]);
  }
  // 2. Static reading acquires on open, resets on activity, releases after idle timeout.
  {
    const logs=[],win=fakeWin({AndroidShell:{keepAwake:on=>logs.push(on)}}),doc=fakeDoc(),clk=clock();
    const w=WakeLock.create({window:win,document:doc,now:clk.now,setTimeout:clk.setTimeout,clearTimeout:clk.clearTimeout,idleMs:60000});
    w.bind();w.read(true);assert.equal(w.isHeld(),true);
    clk.advance(30000);doc.fire('pointerdown');clk.advance(30000);assert.equal(w.isHeld(),true,'interaction resets the idle timer');
    clk.advance(30001);assert.equal(w.isHeld(),false,'static reading releases after idle');assert.deepEqual(logs,[true,false]);
    doc.fire('scroll');assert.equal(w.isHeld(),true,'activity after idle reacquires');w.stop();assert.equal(w.isHeld(),false);
  }
  // 3. Background releases immediately; returning reacquires when the reader is still open.
  {
    const logs=[],win=fakeWin({AndroidShell:{keepAwake:on=>logs.push(on)}}),doc=fakeDoc(),clk=clock();
    const w=WakeLock.create({window:win,document:doc,now:clk.now,setTimeout:clk.setTimeout,clearTimeout:clk.clearTimeout,idleMs:60000});
    w.bind();w.read(true);assert.equal(w.isHeld(),true);
    doc.hidden=true;doc.visibilityState='hidden';doc.fire('visibilitychange');assert.equal(w.isHeld(),false);
    doc.hidden=false;doc.visibilityState='visible';doc.fire('visibilitychange');assert.equal(w.isHeld(),true,'visibilitychange reacquires');
    win.fire('pagehide');assert.equal(w.isHeld(),false,'pagehide releases');assert.deepEqual(logs,[true,false,true,false]);
  }
  // 4. iOS shell bridge posts booleans to keepAwake; reset on background is in SceneDelegate.
  {
    const msgs=[],win=fakeWin({webkit:{messageHandlers:{keepAwake:{postMessage:on=>msgs.push(on)}}}}),doc=fakeDoc(),clk=clock();
    const w=WakeLock.create({window:win,document:doc,now:clk.now,setTimeout:clk.setTimeout,clearTimeout:clk.clearTimeout,idleMs:60000});
    assert.equal(w.kind,'ios');w.play();w.pause();assert.deepEqual(msgs,[true,false]);
  }
  // 5. Web Screen Wake Lock: request, release, visibility re-acquire and system release retry.
  {
    let requested=0,released=0,sentinelListeners=[];
    const nav={wakeLock:{request:async type=>{
      assert.equal(type,'screen');requested++;
      const s={released:false,
        release:async()=>{s.released=true;released++},
        addEventListener:(type,fn)=>{if(type==='release')sentinelListeners.push(fn)}};
      return s;
    }}};
    const doc=fakeDoc(),clk=clock(),win=fakeWin({navigator:nav});
    const w=WakeLock.create({window:win,document:doc,navigator:nav,now:clk.now,setTimeout:clk.setTimeout,clearTimeout:clk.clearTimeout,idleMs:60000,native:null});
    assert.equal(w.kind,'web');w.bind();w.play();
    await flush();
    assert.equal(requested,1);assert.equal(released,0);
    doc.hidden=true;doc.visibilityState='hidden';doc.fire('visibilitychange');await flush();
    assert.equal(released,1);
    doc.hidden=false;doc.visibilityState='visible';doc.fire('visibilitychange');await flush();
    assert.equal(requested,2,'visible playback reacquires the web wake lock');
    sentinelListeners[1]();await flush();
    assert.equal(requested,3,'system release retries while still wanted');
    w.pause();await flush();
    assert.equal(released,2);
  }
  // 6. No wake lock API and no bridge: methods stay harmless.
  {
    const w=WakeLock.create({window:{},document:fakeDoc(),native:null});
    assert.equal(w.kind,'web');w.play();w.pause();w.read(true);w.activity();w.stop();assert.equal(w.isHeld(),false);
  }
  console.log('Wake lock controller checks passed');
})().catch(e=>{console.error(e);process.exitCode=1});
