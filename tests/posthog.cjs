#!/usr/bin/env node
// The web sender (web/posthog.js) that the site, Android and iOS run: nothing goes out when the key is
// empty or the switch is off, off deletes the anonymous id and on again creates a new one, and what
// does go out carries the app name and no free-form property.
// Run: node tests/posthog.cjs
const assert=require('assert'),path=require('path');
const PostHog=require(path.join(__dirname,'..','web','posthog.js'));

const store=(init={})=>{const m=Object.assign({},init);return{
  m,
  read:k=>k in m?m[k]:null,
  write:(k,v)=>{m[k]=v},
  remove:k=>{delete m[k]}
}};
const make=(opts={})=>{const sent=[];const st=opts.store||store();const ph=PostHog.create(Object.assign({store:st,send:b=>sent.push(...b)},opts));return{ph,sent,st}};

// the key is empty: the whole module is dead
let {ph,sent}=make({key:''});
ph.track('app_opened');ph.optOut();
assert.deepStrictEqual(sent,[]);

// the reader switched it off: no event at all, not even a last one, and the id is gone
({ph,sent,st}=make());
ph.track('app_opened');
assert.strictEqual(sent.length,1);
const firstId=st.read('sr:anon');
assert.ok(firstId);
ph.setOptOut(true);
assert.strictEqual(ph.on(),false);
assert.strictEqual(st.read('sr:anon'),null,'anonymous id deleted on opt-out');
assert.strictEqual(st.read('sr:analytics'),'false');
ph.track('reading_session_completed',{wpm_bucket:'250_399'});
ph.optOut();
assert.strictEqual(sent.length,1,'off sends nothing, not even an opt-out event');

// the switch comes back on: a new anonymous id is created
ph.setOptOut(false);
ph.track('app_opened');
assert.strictEqual(sent.length,2);
assert.notStrictEqual(sent[1].distinct_id,firstId,'on again means a new id');
assert.strictEqual(st.read('sr:anon'),sent[1].distinct_id);

// what does go out
({ph,sent,st}=make());
ph.track('reading_session_completed',{wpm_bucket:'250_399',minutes_bucket:'5_14',title:'Der Prozess',text:'hello',note:'x'});
assert.strictEqual(sent.length,1);
const e=sent[0];
assert.strictEqual(e.event,'reading_session_completed');
assert.strictEqual(e.properties.app,'speedready');
assert.strictEqual(e.properties.wpm_bucket,'250_399');
for(const k of ['title','text','note'])assert.ok(!(k in e.properties),k+' must never be sent');
for(const k of ['app','platform','app_version','locale','$process_person_profile'])assert.ok(k in e.properties,k);
assert.strictEqual(e.properties.$process_person_profile,false);
assert.ok(e.distinct_id&&e.timestamp&&e.uuid);

// a choice that cannot be read counts as off, not as never chosen; no id is minted while off
{
  const st=store({'sr:analytics':'broken','sr:anon':'old-id'});
  const {ph,sent}=make({store:st});
  assert.strictEqual(ph.on(),false);
  assert.strictEqual(ph.choice(),'unreadable');
  assert.strictEqual(ph.optedOut(),true);
  ph.track('app_opened');
  assert.deepStrictEqual(sent,[]);
  assert.strictEqual(st.read('sr:anon'),null,'lingering id removed while off');
}
{
  const st=store();
  const {ph}=make({store:st});
  assert.strictEqual(ph.choice(),'missing');
  assert.strictEqual(ph.on(),true,'never chosen defaults to on');
  ph.setOptOut(true);
  assert.strictEqual(st.read('sr:anon'),null,'no id stored while off');
  assert.strictEqual(ph.choice(),'off');
}
{
  const ph=PostHog.create({key:'phc_test',send:()=>{},store:{read:()=>{throw new Error('denied')},write:()=>{throw new Error('denied')},remove:()=>{throw new Error('denied')}}});
  assert.strictEqual(ph.on(),false,'unreadable storage counts as off');
  ph.track('app_opened');
}

// storage that reads empty and refuses every write: the switch still has to take effect now
{
  const sent=[];
  const ph=PostHog.create({key:'phc_test',
    store:{read:()=>null,write:()=>{throw new Error('quota')}},   // what a full/private localStorage looks like
    send:b=>sent.push(...b)});
  ph.setOptOut(true);ph.track('app_opened');
  assert.deepStrictEqual(sent,[],'an opt-out that could not be saved must still stop the events');
  assert.strictEqual(ph.on(),false);
}

// one anonymous id per device, kept
const kept=store();
PostHog.create({store:kept,send:()=>{}});PostHog.create({store:kept,send:()=>{}});
const sent2=[];const c=PostHog.create({store:kept,send:x=>sent2.push(...x)});
c.track('app_opened');PostHog.create({store:kept,send:()=>{}}).track('app_opened');
assert.strictEqual(sent2[0].distinct_id,kept.read('sr:anon'));

console.log('posthog web module: ok');
