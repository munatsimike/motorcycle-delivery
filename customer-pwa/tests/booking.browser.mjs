// Run from customer-pwa with node --test tests/booking.browser.mjs.
// Use the actual screens and BrowserRouter, replacing only session and remote reads/writes.
import { build } from 'vite';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const browser = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

const session = `
  export const token = 'fixture.' + btoa(JSON.stringify({sub:'local-test'})) + '.fixture';
  const accessToken = async () => token;
  export const useSession = () => ({accessToken});
`;
const fixtures = {
  'auth/sessionContext': session,
  'account/sessionDataCache': `
    export const loadSessionAccount = async () => ({marketplaceEnabled:true, name:'John Muti', phone:'+263771234567'});
    export const loadSessionAddresses = async () => [];
  `,
  'booking/api': `
    export const quoteDelivery = async () => ({distanceMeters:1200, pricingVersion:1, currency:'USD', serviceClass:'EXPRESS', suggestedPrice:'4.00'});
    export const createDelivery = async (_, booking, price) => {
      window.sent.push(price);
      if (window.scenario === 'failure') throw Error('Network request failed');
      if (window.scenario === 'logout') localStorage.clear();
      return {id:'local-created'};
    };
    export const bookingAttemptStatus = async () => ({state:'completed',deliveryId:'local-recovered'});
  `,
  'deliveries/api': `
    import { readCustomerDeliveryDetail } from './tracking';
    export const listDeliveries = async () => ({totalPages:1, deliveries:window.scenario === 'retry' ? [{status:'NO_RIDER_FOUND', id:'local-retry'}] : []});
    export const loadDelivery = async (_, id) => readCustomerDeliveryDetail({
      id, status: id === 'cancelled' ? 'CANCELLED' : id === 'done' ? 'DELIVERED' : id === 'expired' ? 'NO_RIDER_FOUND' : 'CREATED', currency:'USD', offeredPrice:'4.00',
      suggestedPrice:'4.00',customerOffer:'4.00', serviceClass:'EXPRESS', distanceMeters:1200, pricingVersion:1,
      offerResponseExpiresAt:id === 'expired' ? new Date(Date.now()-10000).toISOString() : null,
      searchExpiresAt:new Date(Date.now()+90000).toISOString(),
      cancellation:id==='cancelled' ? {actor:'RIDER',afterPickup:false} : null,
      pickup:{address:'66A Main Road, Mufakose',latitude:-17.8,longitude:31.05,contactName:'Sender Muti'},
      dropoff:{address:'22 Long Street, Harare',latitude:-17.82,longitude:31.06,contactName:'Linda Moyo '+'M'.repeat(65)},
      parcel:{description:'Parcel'}
    });
    export const adjustOffer = async (_,id,price) => {window.sent.push(price)};
    export const searchForRider = async (_,id) => {window.retried=id};
    export const loadOffers = async () => [];
    export const deliveryErrorMessage = (e) => e.message;
  `,
  'home/nearbyApi': 'export const fetchNearbyRiders = async () => ({count:0,points:[]});',
};

async function bundle() {
  const entry = resolve('tests/booking-fixture.tsx');
  const result = await build({
    configFile:false, envFile:false, logLevel:'error', publicDir:false,
    esbuild:{jsx:'automatic'},
    build:{write:false, minify:false, rollupOptions:{input:entry, output:{inlineDynamicImports:true}}},
    plugins:[{
      name:'local-booking-fixtures',
      resolveId(id) { if (id === entry) return id; },
      load(id) {
        if (id !== entry) return;
        return `
          import {createRoot} from 'react-dom/client';
          import {BrowserRouter,Routes,Route} from 'react-router-dom';
          import {PageTransitionLinks} from '../src/app/PageTransitionLinks';
          import {BookPage} from '../src/pages/BookPage';
          import {DeliveryDetailsPage} from '../src/pages/DeliveryDetailsPage';
          import {token} from '../src/auth/sessionContext';
          import {emptyBookingDraft} from '../src/booking/draft';
          document.documentElement.dataset.theme = location.search === '?failure' || location.search === '?done' ? 'dark' : 'light';
          window.sent = [];
          window.scenario = location.search.slice(1);
          localStorage.clear();
          localStorage.setItem('riders.customer.session', JSON.stringify({accessToken:token, refreshToken:'local', accessTokenExpiresAt:'2099', refreshTokenExpiresAt:'2099'}));
          const draft = emptyBookingDraft();
          draft.serviceClass = 'EXPRESS';
          Object.assign(draft.pickup,{address:'66A Main Road, Mufakose',latitude:'-17.8000000',longitude:'31.0500000',coordinateSource:'GOOGLE_PLACES',placeId:'one'});
          Object.assign(draft.dropoff,{address:'22 Long Street, Harare',latitude:'-17.8200000',longitude:'31.0600000',coordinateSource:'GOOGLE_PLACES',placeId:'two',contactName:'Linda Moyo',contactPhone:'0771234567'});
          history.replaceState({idx:0},'', '/home');
          history.pushState({idx:1,usr:{rebook:draft}},'',['done','expired','cancelled'].includes(window.scenario) ? '/deliveries/'+window.scenario : '/book');
          createRoot(document.querySelector('#root')).render(<BrowserRouter><PageTransitionLinks/><Routes>
            <Route path="/book" element={<BookPage/>}/>
            <Route path="/deliveries/:id" element={<DeliveryDetailsPage/>}/>
            <Route path="/home" element={<div>Home</div>}/>
          </Routes></BrowserRouter>);
        `;
      },
      transform(source, id) {
        for (const [file, code] of Object.entries(fixtures)) {
          if (!id.replaceAll('\\','/').match('/src/'+file+'[.]tsx?$')) continue;
          const missing = [...source.matchAll(/export (?:async )?function (\w+)/g)]
            .map(m => m[1]).filter(name => !code.includes('const '+name+' ='));
          return code + missing.map(name=>'export function '+name+'(){throw Error("Unexpected '+name+'")}').join('\n');
        }
      },
    }],
  });
  return result.output.find(o=>o.type==='chunk').code;
}

// A private browser profile and a same-origin-only fixture keep this independent of live sessions.
test('booking and delivery screens in Chrome', {timeout:120000}, async t => {
  assert.ok(browser, 'Install Chrome or Edge to run this test');
  const js = await bundle();
  const css = readFileSync('src/styles/app.css','utf8').replace("@import './tokens.css';",readFileSync('src/styles/tokens.css','utf8'));
  const server = createServer((req,res)=>{
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src data:");
    if (req.url === '/app.js') {
      res.setHeader('Content-Type','text/javascript');
      res.end(js);
    } else {
      res.setHeader('Content-Type','text/html');
      res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+css+'</style><div class="customer-app" id="root"></div><script src="/app.js" type="module"></script>');
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const profile = mkdtempSync(join(tmpdir(),'riders-test-'));
  const child = spawn(browser,['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--user-data-dir='+profile,'--remote-debugging-pipe','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
  const exit = new Promise(resolve=>child.once('exit',resolve));
  t.after(async()=>{
    child.kill();
    await exit;
    rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  });
  let sessionId, seq=0, buf='';
  const pending = new Map(), exceptions=[];
  child.stdio[4].setEncoding('utf8').on('data',data=>{
    buf+=data;
    while(buf.includes('\0')){
      const end=buf.indexOf('\0');
      const msg=JSON.parse(buf.slice(0,end));
      buf=buf.slice(end+1);
      if(msg.method==='Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.exception?.description);
      if(msg.id){pending.get(msg.id)?.(msg);pending.delete(msg.id)}
    }
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;
    pending.set(id,m=>m.error?reject(Error(m.error.message)):resolve(m.result));
    child.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
  });
  const {targetId}=await send('Target.createTarget',{url:'about:blank'});
  sessionId=(await send('Target.attachToTarget',{targetId,flatten:true})).sessionId;
  await send('Runtime.enable');
  const run=async expression=>{
    const result=await send('Runtime.evaluate',{expression,returnByValue:true});
    if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  async function waitFor(expression){
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setTimeout(resolve,80));
      if(exceptions.length) throw Error(exceptions.join('\n'));
      if(await run(expression)) return;
    }
    assert.fail(expression+' timed out on '+await run('location.pathname+" "+document.body.innerText'));
  }
  for(const [scenario,width] of [['success',320],['failure',390],['retry',390],['logout',320],['done',320],['expired',320],['cancelled',390]]){
    await t.test(scenario,async()=>{
      exceptions.length=0;
      await send('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:true});
      await send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/?'+scenario});
      await waitFor('window.scenario==='+JSON.stringify(scenario));
      const price=async value=>run(`(()=>{const input=document.querySelector('input[inputmode=decimal]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'${value}');
        input.dispatchEvent(new Event('input',{bubbles:true}));return input.value})()`);
      if(scenario==='cancelled'){
        await waitFor('!!document.querySelector(".outcome a")');
        await run('document.querySelector(".outcome a").click()');
        await waitFor('document.querySelector("#pickup-contact-name")?.value==="Sender Muti"');
        assert.equal(await run('history.state.usr.rebook.dropoff.address'),'22 Long Street, Harare');
        assert.deepEqual(await run('sent'),[]);
        return;
      }
      if(scenario==='expired'){
        await waitFor('!!document.querySelector(".facts-adjust-icon")');
        assert.equal(await run('getComputedStyle(document.querySelector(".offer-response-timer")).gap'),'6px');
        await run('document.querySelector(".facts-adjust-icon").click()');
        await waitFor('!!document.querySelector("#adjust-price-input")');
        await price('4.555');
        await run('document.querySelector(".price-sheet-save").click()');
        await waitFor('!!document.querySelector("#adjust-price-error")');
        assert.deepEqual(await run('sent'),[]);
        assert.equal(await price('4.5'),'4.5');
        await run('document.querySelector(".price-sheet-save").click()');
        await waitFor('sent.length===1');
        assert.deepEqual(await run('sent'),['4.50']);
        return;
      }
      if(scenario==='done'){
        await waitFor('document.querySelector(".delivered-summary")?.innerText.includes("Linda Moyo")');
        assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true);
        return;
      }
      const next='document.querySelector(".book-actions button")';
      await waitFor('document.querySelector("#pickup-contact-name")?.value==="John Muti"');
      assert.equal(await run('document.querySelector("#pickup-contact-name").placeholder'),'e.g. John Muti');
      assert.deepEqual(await run(`(() => {
        const address = document.querySelector('.book-address').getBoundingClientRect();
        const action = document.querySelector('.book-current-location');
        const content = document.createRange();
        content.selectNodeContents(action);
        const box = content.getBoundingClientRect();
        const hint = document.querySelector('label[for="pickup-landmark"]').getBoundingClientRect();
        return { above: Math.round(box.top - address.bottom), below: Math.round(hint.top - box.bottom), padding: getComputedStyle(action).padding };
      })()`), { above: 8, below: 16, padding: '8px 0px' });
      for(const heading of ['Drop-off','Parcel details','Review']){
        await run(next+'.click()');
        await waitFor('document.querySelector("h1")?.innerText==='+JSON.stringify(heading));
        if(heading==='Drop-off') assert.equal(await run('document.querySelector("#drop-off-contact-name").placeholder'),'e.g. Linda Moyo');
      }
      assert.equal(await run('history.state.bookingHold'),true);
      assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'),true);
      assert.equal(await run(`[...document.querySelectorAll('.book-stop-copy')].filter(el=>{
        const pin=el.querySelector('.stop-address-pin').getBoundingClientRect(), box=el.getBoundingClientRect();
        return Math.abs(pin.top+pin.height/2-box.top-box.height/2)<1;
      }).length`),2);
      if(scenario==='success'){
        for(const invalid of ['-4','1000.001']){
          assert.equal(await price(invalid),invalid);
          await run(next+'.click()');
          await waitFor('document.body.innerText.includes("Enter an amount")');
          assert.deepEqual(await run('sent'),[]);
        }
      }
      assert.equal(await price('4'),'4');
      await run(next+'.click();'+next+'?.click()');
      if(scenario==='logout'){
        await waitFor('sent.length===1 && !localStorage.getItem("riders.customer.session") && !document.querySelector(".book-actions button")?.disabled');
        assert.equal(await run('location.pathname'),'/book');
        return;
      }
      if(scenario==='failure'){
        await waitFor('document.body.innerText.includes("Could not confirm")');
        await run(next+'.click()');
      }
      if(scenario==='retry'){
        await waitFor('!!document.querySelector(".book-existing-dialog .confirm-accept")');
        await run('document.querySelector(".book-existing-dialog .confirm-accept").click()');
      }
      const id=scenario==='retry'?'local-retry':scenario==='failure'?'local-recovered':'local-created';
      await waitFor('location.pathname==="/deliveries/'+id+'" && !!document.querySelector(".track-offers-sheet")');
      assert.deepEqual(await run('sent'),scenario==='retry'?[]:['4.00']);
      if(scenario==='retry') assert.equal(await run('retried'),id);
      await run('history.back()');
      await waitFor('document.querySelector("h1")?.innerText==="Pickup"');
      assert.equal(await run('document.body.innerText.includes("Confirm booking")'),false);
      await run('history.back()');
      await waitFor('location.pathname==="/home"');
    });
  }
});

