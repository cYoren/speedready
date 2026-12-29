// Keep the screen awake while the reader is actively reading.
// Playback (RSVP or pacer) holds the screen awake until it stops. Static reading holds it
// while the book is open and the reader interacts (tap, key, scroll), then lets go after
// IDLE_MS without activity so a reader who falls asleep does not keep the phone lit all night.
// Native shells get a bridge because WebViews do not consistently expose the Screen Wake Lock API.
// Works as a page script (window.WakeLock) or a Node module for tests.
(function(root,factory){
  if(typeof module!=='undefined'&&module.exports)module.exports=factory(root);
  else root.WakeLock=factory(root);
})(typeof self!=='undefined'?self:this,function(root){
  const IDLE_MS=5*60*1000;

  function nativeBridge(win){
    const ios=win&&win.webkit&&win.webkit.messageHandlers&&win.webkit.messageHandlers.keepAwake;
    if(ios&&typeof ios.postMessage==='function')return{kind:'ios',set:on=>ios.postMessage(!!on)};
    const android=win&&win.AndroidShell;
    if(android&&typeof android.keepAwake==='function')return{kind:'android',set:on=>android.keepAwake(!!on)};
    return null;
  }

  function create(options={}){
    const win=options.window||root;
    const doc=options.document||(win&&win.document)||null;
    const nav=options.navigator||(win&&win.navigator)||null;
    const now=options.now||(()=>Date.now());
    const setT=options.setTimeout||((fn,ms)=>setTimeout(fn,ms));
    const clearT=options.clearTimeout||(id=>clearTimeout(id));
    const idleMs=options.idleMs??IDLE_MS;
    const native=options.native!==undefined?options.native:nativeBridge(win);
    const requestWake=options.requestWakeLock||(nav&&nav.wakeLock&&typeof nav.wakeLock.request==='function'
      ?()=>nav.wakeLock.request('screen'):null);

    let playing=false,reading=false;
    let visible=doc?(doc.visibilityState?doc.visibilityState!=='hidden':!doc.hidden):true;
    let lastActivity=now(),idleExpired=true;
    let timer=null,stopped=false,suspended=false,held=false,sentinel=null,requesting=false;
    let resumeState=null;
    let bound=false,off=[];

    function shouldHold(){
      if(stopped||suspended||!visible)return false;
      if(playing)return true;
      return reading&&!idleExpired;
    }
    function clearTimer(){if(timer!=null){clearT(timer);timer=null}}
    function armTimer(){
      clearTimer();
      if(stopped||!visible||playing||!reading||idleExpired)return;
      const left=lastActivity+idleMs-now();
      if(left<=0){idleExpired=true;return}
      timer=setT(()=>{timer=null;idleExpired=true;apply()},left);
    }
    function dropSentinel(){
      const s=sentinel;sentinel=null;
      if(s&&typeof s.release==='function'){
        try{const p=s.release();p&&typeof p.catch==='function'&&p.catch(()=>{})}catch{}
      }
    }
    function requestWeb(){
      if(!requestWake||sentinel||requesting)return;
      requesting=true;
      Promise.resolve().then(()=>requestWake()).then(s=>{
        requesting=false;
        if(!shouldHold()){
          held=false;
          try{
            const p=s&&typeof s.release==='function'&&s.release();
            p&&typeof p.catch==='function'&&p.catch(()=>{});
          }catch{}
          return;
        }
        sentinel=s;
        if(s&&typeof s.addEventListener==='function'){
          s.addEventListener('release',()=>{       // the system released it: retry only if still wanted
            if(sentinel!==s)return;
            sentinel=null;
            if(shouldHold()){held=false;apply()}
          });
        }
      }).catch(()=>{
        requesting=false;
        if(!sentinel)held=false;   // a rejected request is not held; the next activity or play retries
      });
    }
    function apply(){
      const want=shouldHold();
      if(want===held)return;
      held=want;
      if(native){native.set(want);return}
      if(want)requestWeb();else dropSentinel();
    }

    function setVisible(value){
      const v=!!value;
      if(v===visible)return;
      visible=v;
      if(!visible){clearTimer();apply();return}
      if(reading||playing){lastActivity=now();idleExpired=false}
      armTimer();
      apply();
    }
    function activity(){
      lastActivity=now();
      if(reading||playing){
        idleExpired=false;
        armTimer();
        apply();
      }
    }
    function play(){
      if(playing)return;
      playing=true;
      lastActivity=now();idleExpired=false;
      clearTimer();
      apply();
    }
    function pause(){
      if(!playing)return;
      playing=false;
      clearTimer();
      idleExpired=true;      // pausing playback releases the wake lock at once; the next interaction resumes static reading
      apply();
    }
    function read(on){
      on=!!on;
      if(on===reading)return;
      reading=on;
      if(on){lastActivity=now();idleExpired=false;armTimer()}
      else {clearTimer();idleExpired=true}
      apply();
    }
    function stop(){
      stopped=true;playing=false;reading=false;idleExpired=true;
      suspended=false;resumeState=null;
      clearTimer();
      apply();
    }
    function onPageHide(){
      resumeState={stopped,playing,reading,idleExpired};
      suspended=true;
      clearTimer();
      apply();
    }
    function onPageShow(e){
      if(!e||!e.persisted)return;
      suspended=false;
      if(resumeState){
        const s=resumeState;resumeState=null;
        stopped=s.stopped;playing=s.playing;reading=s.reading;idleExpired=s.idleExpired;
        if((playing||reading)&&!idleExpired)lastActivity=now();
      }
      visible=doc?(doc.visibilityState?doc.visibilityState!=='hidden':!doc.hidden):true;
      armTimer();
      apply();
    }
    function bind(){
      if(bound||!doc)return unbind;
      bound=true;
      const onVisibility=()=>setVisible(!(doc.hidden||doc.visibilityState==='hidden'));
      const onActivity=()=>activity();
      const events=[
        [doc,'visibilitychange',onVisibility],
        [doc,'pointerdown',onActivity],
        [doc,'keydown',onActivity],
        [doc,'wheel',onActivity],
        [doc,'touchstart',onActivity]
      ];
      events.forEach(([target,type,fn])=>{target.addEventListener(type,fn,{passive:true})});
      doc.addEventListener('scroll',onActivity,true);
      if(win&&typeof win.addEventListener==='function'){
        win.addEventListener('pagehide',onPageHide);
        win.addEventListener('pageshow',onPageShow);
      }
      off=()=>{
        events.forEach(([target,type,fn])=>{target.removeEventListener(type,fn,{passive:true})});
        doc.removeEventListener('scroll',onActivity,true);
        if(win&&typeof win.removeEventListener==='function'){
          win.removeEventListener('pagehide',onPageHide);
          win.removeEventListener('pageshow',onPageShow);
        }
        bound=false;
      };
      return off;
    }
    function unbind(){if(typeof off==='function')off();off=[]}

    return {
      IDLE_MS:idleMs,
      kind:native?native.kind:'web',
      bind,unbind,play,pause,read,activity,setVisible,stop,
      isHeld:()=>held,isPlaying:()=>playing,isReading:()=>reading,isVisible:()=>visible
    };
  }

  return {IDLE_MS,create,nativeBridge};
});
