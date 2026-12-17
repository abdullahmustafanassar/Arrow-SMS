import test from 'node:test';
import assert from 'node:assert/strict';
import { makeReadiness } from '../api/readiness.js';
const bearer = 'synthetic-readiness-test-secret-0123456789';
const env = {SMS_READINESS_TOKEN: bearer,TURSO_DATABASE_URL:'libsql://synthetic-example.turso.io',TURSO_AUTH_TOKEN:'synthetic-db-token'};
const run = async (handler,authorization = 'Bearer ' + bearer,method='GET') => {
  const headers={};
  const res={setHeader(k,v){headers[k]=v},end(v){this.body=v}};
  await handler({method,headers:{authorization}},res);
  return {code:res.statusCode,body:JSON.parse(res.body),headers};
};
test('auth required and absence not disclosed',async()=>{
  const transport=()=>assert.fail('transport was called');
  for(const [cfg,key,method] of [[env,'wrong','GET'],[{},'Bearer '+bearer,'GET'],[env,'Bearer '+bearer,'POST']]){
    const result=await run(makeReadiness({env:cfg,transport}),key,method);
    assert.equal(result.code,404);
    assert.deepEqual(result.body,{status:'not_found'});
    assert.equal(result.headers['Cache-Control'],'no-store');
  }
});
test('only an authorized probe sends SELECT 1 to Turso and verifies the exact result', async()=>{
  const transport=async(url,req)=>{
    assert.equal(url.href,'https://synthetic-example.turso.io/v2/pipeline');
    assert.equal(req.method,'POST');
    assert.equal(req.redirect,'error');
    assert.equal(req.headers.Authorization,'Bearer synthetic-db-token');
    assert.deepEqual(JSON.parse(req.body),{requests:[{type:'execute',stmt:{sql:'SELECT 1'}},{type:'close'}]});
    return {ok:true,json:async()=>({results:[{type:'ok',response:{type:'execute',result:{rows:[[{type:'integer',value:'1'}]]}}},{type:'ok',response:{type:'close'}}]})};
  };
  assert.deepEqual((await run(makeReadiness({env,transport}))).body,{status:'ready'});
});
test('missing config, non-Turso host and upstream faults fail closed',async()=>{
  for(const cfg of [{SMS_READINESS_TOKEN:bearer},{...env,TURSO_DATABASE_URL:'https://not-turso.invalid'},{...env,TURSO_DATABASE_URL:'https://x.turso.io@not-turso.invalid'}]){
    let touched=false;
    const result=await run(makeReadiness({env:cfg,transport:()=>{touched=true}}));
    assert.equal(result.code,503);
    assert.equal(touched,false);
  }
  for(const transport of [async()=>({ok:false}),async()=>({ok:true,json:async()=>({results:[{type:'error',error:{message:'private upstream details'}}]})}),async()=>{throw Error('private upstream details')} ]){
    const result=await run(makeReadiness({env,transport}));
    assert.equal(result.code,503);
    assert.deepEqual(result.body,{status:'unavailable'});
  }
});
