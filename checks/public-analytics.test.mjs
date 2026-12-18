import {test} from 'node:test'; import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs'; import {createHash} from 'node:crypto'; import vm from 'node:vm';
const page=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const source=page.match(/<script>([\s\S]+?)<\/script>/)[1];
const config=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url)));
const site='https://sms.arrowsolutions-eg.com';
function simulate(href,stored,privacy={}){
 const els=Object.fromEntries(['allow','deny','controls','status'].map(key=>[key,{hidden:true,setAttribute(){},addEventListener(_,fn){this.click=fn;}}]));
 const nodes=[];const store=new Map(stored?[['arrow-sms-analytics:v1',stored]]:[]);
 const document={cookie:'',querySelector:q=>els[q.match(/analytics-(\w+)/)[1]],createElement:()=>({remove(){this.removed=true;}}),head:{appendChild:e=>nodes.push(e)}};
 const window={location:new URL(href),addEventListener(){}};
 vm.runInNewContext(source,{window,document,navigator:privacy,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}});
 return {els,window,nodes};
}
test('default off; one manual canonical page view after explicit consent; denial disables',()=>{
 const {els,window,nodes}=simulate(site+'/');assert.equal(nodes.length,0);assert.equal(window.dataLayer,undefined);
 els.allow.click();assert.equal(nodes.length,1);
 const events=Array.from(window.dataLayer).filter(x=>x[0]==='event');
 assert.equal(events.length,1);assert.equal(events[0][1],'page_view');assert.equal(events[0][2].page_location,site+'/');assert.equal(events[0][2].page_referrer,'');
 els.deny.click();assert.equal(window['ga-disable-G-Y5G6MC1ZS7'],true);assert.equal(nodes[0].removed,true);
});
test('reject alternate hosts, query, hash, private path, GPC and DNT even when stored consent exists',()=>{
 for(const href of ['https://example.test/',site+'/?secret=synthetic',site+'/#synthetic',site+'/portal',site+'/index.html'])assert.equal(simulate(href,'allow').nodes.length,0,href);
 assert.equal(simulate(site+'/','allow',{globalPrivacyControl:true}).nodes.length,0);
 assert.equal(simulate(site+'/','allow',{doNotTrack:'1'}).nodes.length,0);
});
test('only the canonical root policy permits the exact inline script',()=>{
 const csp=r=>r.headers.find(h=>h.key==='Content-Security-Policy')?.value;
 const hash=createHash('sha256').update(source).digest('base64'); const [allow,other,...rest]=config.headers.filter(csp);
 assert.equal(allow.source,'/');assert.match(allow.has[0].value,/sms/);assert.ok(csp(allow).includes(hash));
 for(const rule of [other,...rest])assert.doesNotMatch(csp(rule),/google|script-src/);
});
