import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createPilotHandler} from '../pilot/pilot-http.js';

test('async persistence works through the private HTTP entry point',async t => {
  const principal={school:'fixture-north',subject:'fixture-registrar'};
  let storeCalls=0;
  const store={
    async admit(p,learner){
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(p,principal);
      storeCalls++;
      if (learner==='reject') throw new Error('private provider details');
      return {status:learner==='denied'?'denied':'saved'};
    }
  };
  const key='synthetic-registry-session';
  const server=createServer(createPilotHandler({store,verifySession:async token=>token===key?principal:null}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  async function submit(learner,token) {
    const headers={'content-type':'application/json'};
    if(token) headers.authorization='Bearer '+token;
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/pilot/admissions',{
      method:'POST',headers,body:JSON.stringify({learner})
    });
    assert.equal(response.headers.get('cache-control'),'no-store');
    return [response.status,await response.json()];
  }
  assert.deepEqual(await submit('sample'),[401,{status:'unauthorized'}]);
  assert.equal(storeCalls,0);
  assert.deepEqual(await submit('sample',key),[201,{status:'saved'}]);
  assert.deepEqual(await submit('denied',key),[404,{status:'not_found'}]);
  assert.deepEqual(await submit('reject',key),[503,{status:'unavailable'}]);
  assert.equal(storeCalls,3);
});
