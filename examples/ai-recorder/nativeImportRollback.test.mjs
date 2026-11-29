import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Exercise the native adapter's directory listing and rollback through the Expo
// API boundary. A failed atomic rename must discard both staging files.
test('a failed native promotion disappears on reopen and can be retried', async t => {
  const files = new Map();
  let failPromotion = true;
  class File {
    constructor(parent, name) { this.name = name ?? parent; this.path = name ? parent.path + "/" + name : parent; }
    get exists() { return files.has(this.path); }
    get size() { return files.get(this.path)?.length ?? 0; }
    copy(target) { files.set(target.path, files.get(this.path)); }
    write(bytes) { files.set(this.path, bytes); }
    delete() { files.delete(this.path); }
    rename(name) {
      if (failPromotion) throw Error('injected rename failure');
      files.set(name, files.get(this.path));
      this.delete();
      this.path = name;
    }
  }
  class Directory {
    constructor(_,name) { this.path = name; }
    get exists() { return true; }
    create() {}
    list() { return [...files.keys()].filter(path => path.startsWith(this.path+'/')).map(path => new File(this,path.split('/')[1])); }
  }
  const key = Symbol.for('test.import.expo');
  globalThis[key] = {File, Directory};
  t.after(() => { delete globalThis[key]; });
  const sources = {
    'expo-file-system': "export const {File,Directory}=globalThis[Symbol.for('test.import.expo')]; export const Paths={}, FileMode={};",
    'expo-document-picker': "export async function getDocumentAsync(){return {assets:[{uri:'cache',name:'tone.M4A'}]}}",
    'expo': "export function requireNativeModule(){return {promoteImport(id){const {File}=globalThis[Symbol.for('test.import.expo')];new File('.recorder-imports/'+id+'.pending').rename('recordings/'+id); new File('.recorder-imports/'+id+'.name').rename('recordings/'+id+'.name')}}}",
  };
  const hooks = registerHooks({resolve(name, context, next) {
    return Object.hasOwn(sources,name) ? {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(sources[name])} : next(name,context);
  }});
  t.after(() => hooks.deregister());
  const load = serial => import('./mediaLibrary.ts?reopen='+serial);
  const adapter = await load(1);
  const original = Buffer.from([1,2,3,4]);
  files.set('cache',original);
  const picked = await adapter.pickAudio();
  await assert.rejects(picked.commit('import.m4a'),/rename failure/);
  picked.dispose();
  const reopened = await load(2);
  assert.deepEqual(reopened.listRecordings(),[]);
  assert.equal(files.size,0);
  files.set('cache',original);
  failPromotion = false;
  const retry = await reopened.pickAudio();
  await retry.commit('import.m4a');
  retry.dispose();
  assert.deepEqual((await load(3)).listRecordings().map(file => file.name),['import.m4a']);
  assert.deepEqual(files.get('recordings/import.m4a'), original);
  assert.equal(files.get('recordings/import.m4a.name'),'tone.M4A');
});
