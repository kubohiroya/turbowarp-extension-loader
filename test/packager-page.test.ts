import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createRequire} from 'node:module';
import Zip from '@turbowarp/jszip';
import {mountPackagerPage} from '@kubohiroya/turbowarp-extension-loader/packager-page';
const {Packager}=createRequire(import.meta.url)('@turbowarp/packager');
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
// Generation reads, verifies and zips the project asynchronously, which takes far longer on a busy
// machine. Wait for the page's outcome; the deadline only bounds a hang.
const waitFor=async (done: ()=>boolean, describe: ()=>string, timeoutMs=15_000)=>{
    const deadline=Date.now()+timeoutMs;
    while(!done()) {
        if(Date.now()>deadline) assert.fail(describe());
        await tick();
    }
};
function fixture(builtinExtensions?: string[], host: {fetch?: typeof fetch; trusted?: boolean; requestApproval?: Parameters<typeof mountPackagerPage>[0]['ui']['requestApproval']}={}) {
    const dom=new JSDOM('',{url:'https://editor.test/plus-packager.html'});
    const view=dom.window;view.fetch=host.fetch ?? fetch;
    let created=0;const revoked:string[]=[];const blobs:Blob[]=[];
    view.URL.createObjectURL=blob=>{blobs.push(blob as Blob);return `blob:generated-${++created}`;};
    view.URL.revokeObjectURL=url=>{revoked.push(url);};
    const opener={postMessage(){}};Object.defineProperty(view,'opener',{value:opener});
    const page=mountPackagerPage({document:view.document,editorURL:'editor.html',zip:Zip,archiveOptions:{},
        createPackager:()=>new Packager(), runtimeBundle:'globalThis.TurboWarpPlusExtensionHost={installPlusExtensionHost:()=>({enabled:true})};',
        scaffoldingAssets:{scaffolding:'/* fixture */', 'scaffolding-min':'/* fixture */',addons:'/* fixture */'},
        ui:{requestApproval:host.requestApproval ?? (async()=>true),diagnostics(){}},trusted:{catalog:{isTrustedCode:async()=>host.trusted ?? true},listDigests:async()=>[]},
        embedProjectData:async bytes=>bytes,withBusy:async operation=>operation(),withoutBusy:async operation=>operation(),builtinExtensions});
    const send=(bytes: ArrayBuffer, changes: MessageEventInit = {})=>view.dispatchEvent(new view.MessageEvent('message',{origin:view.location.origin,source:opener as unknown as Window,
        data:{twPlusPackage:{type:'project',bytes,name:'Project.sb3'}},...changes}));
    return {dom,view,page,send,revoked,blobs,created:()=>created,button:()=>view.document.querySelector<HTMLButtonElement>('[data-testid="plus-package-generate"]')!};
}
test('the package creates the form and ignores project messages from other origins or windows', t=>{
    const f=fixture();t.after(()=>f.dom.window.close());
    assert.match(f.view.document.title,/単一HTML/);assert.equal(f.button().disabled,true);
    f.send(new ArrayBuffer(1),{origin:'https://evil.test'});assert.equal(f.button().disabled,true);
    f.send(new ArrayBuffer(1),{source:null});assert.equal(f.button().disabled,true);
    f.send(new ArrayBuffer(1));assert.equal(f.button().disabled,false);
    f.page.dispose();f.send(new ArrayBuffer(1));assert.equal(f.view.document.querySelector('main'),null);
});
test('a project without a manifest is refused without creating a download URL', async t=>{
    const f=fixture();t.after(()=>f.dom.window.close());
    const zip=new Zip();zip.file('project.json',JSON.stringify({targets:[]}));
    f.send(await zip.generateAsync({type:'arraybuffer'}));
    f.view.document.querySelector<HTMLInputElement>('[data-testid="plus-package-resources"]')!.checked=true;
    f.button().click();
    const status=()=>f.view.document.querySelector('[role="status"]')!.textContent ?? '';
    await waitFor(()=>/Plus Manifest/.test(status()) && !f.button().disabled,status);
    assert.match(status(),/Plus Manifest/);
    assert.equal(f.created(),0);assert.equal(f.button().disabled,false);
});

test('generation suppresses duplicate clicks, replaces the download URL and revokes it on disposal', async t => {
    const f=fixture();t.after(()=>f.dom.window.close());
    const zip=new Zip();
    zip.file('project.json',JSON.stringify({targets:[{isStage:true,name:'Stage',variables:{},lists:{},broadcasts:{},blocks:{},comments:{},
        costumes:[],sounds:[],currentCostume:0,volume:100,layerOrder:0,tempo:60,videoTransparency:50,videoState:'on',textToSpeechLanguage:null}],
        monitors:[],extensions:[],extensionURLs:{},meta:{semver:'3.0.0',vm:'2.0.0',agent:'fixture'},turboWarpPlus:{schemaVersion:1,extensions:[]}}));
    const archive=await zip.generateAsync({type:'arraybuffer'});
    const waitForDownload=()=>waitFor(()=>!f.view.document.querySelector<HTMLAnchorElement>('[data-testid="plus-package-download"]')!.hidden,
        ()=>f.view.document.querySelector('[role="status"]')!.textContent ?? 'download missing');
    f.send(archive);
    f.view.document.querySelector<HTMLInputElement>('[data-testid="plus-package-resources"]')!.checked=true;
    f.button().click();f.button().click();
    await waitForDownload();
    assert.equal(f.created(),1);
    const download=f.view.document.querySelector<HTMLAnchorElement>('[data-testid="plus-package-download"]')!;
    assert.equal(download.download,'Project.html');
    f.button().click();await waitForDownload();
    assert.equal(f.created(),2);assert.deepEqual(f.revoked,['blob:generated-1']);
    f.page.dispose();assert.deepEqual(f.revoked,['blob:generated-1','blob:generated-2']);
});

test('a project without a manifest that uses only built-ins of the host is packaged unchanged', async t=>{
    const stage={isStage:true,name:'Stage',variables:{},lists:{},broadcasts:{},blocks:{},comments:{},costumes:[],sounds:[],currentCostume:0,
        volume:100,layerOrder:0,tempo:60,videoTransparency:50,videoState:'on',textToSpeechLanguage:null};
    const archive=async (project: Record<string, unknown>)=>{
        const zip=new Zip();
        zip.file('project.json',JSON.stringify({targets:[stage],monitors:[],meta:{semver:'3.0.0',vm:'2.0.0',agent:'fixture'},...project}));
        return zip.generateAsync({type:'arraybuffer'});
    };
    const generate=async (f: ReturnType<typeof fixture>, bytes: ArrayBuffer)=>{
        f.send(bytes);
        f.view.document.querySelector<HTMLInputElement>('[data-testid="plus-package-resources"]')!.checked=true;
        f.button().click();
        const status=()=>f.view.document.querySelector('[role="status"]')!.textContent ?? '';
        await waitFor(()=>!f.view.document.querySelector<HTMLAnchorElement>('[data-testid="plus-package-download"]')!.hidden || /Manifest/.test(status()),status);
        return status();
    };
    const builtin=await archive({extensions:['twplusactorstate'],extensionStorage:{twplusactorstate:{files:{'actor-states/start.yml':'x: 1'}}}});
    const accepted=fixture(['twplusactorstate']);t.after(()=>accepted.dom.window.close());
    await generate(accepted,builtin);
    assert.equal(accepted.view.document.querySelector<HTMLAnchorElement>('[data-testid="plus-package-download"]')!.hidden,false);
    assert.equal(accepted.created(),1);
    const refused=fixture();t.after(()=>refused.dom.window.close());
    assert.match(await generate(refused,builtin) ?? '',/Plus Manifest/);
    assert.equal(refused.created(),0);
});

test('a mix of built-in and custom extensions is packaged after the custom code is fetched and approved', async t=>{
    const code='Scratch.extensions.register({getInfo(){return {id:"x",blocks:[]}}});';
    const stage={isStage:true,name:'Stage',variables:{},lists:{},broadcasts:{},comments:{},costumes:[],sounds:[],currentCostume:0,
        volume:100,layerOrder:0,tempo:60,videoTransparency:50,videoState:'on',textToSpeechLanguage:null,
        blocks:{a:{opcode:'twplusactorstate_save',next:null,parent:null,inputs:{},fields:{},shadow:false,topLevel:true,x:0,y:0}}};
    const zip=new Zip();
    zip.file('project.json',JSON.stringify({targets:[stage],monitors:[],meta:{semver:'3.0.0',vm:'2.0.0',agent:'fixture'},
        extensions:['twplusactorstate','x'],extensionURLs:{x:'https://example.test/x.js'}}));
    const bytes=await zip.generateAsync({type:'arraybuffer'});
    const run=async (fetchImpl: typeof fetch, approve=true, sandboxed?: string[])=>{
        const asked: string[]=[];
        const f=fixture(['twplusactorstate'],{fetch:fetchImpl,trusted:false,
            requestApproval:async spec=>{asked.push(`${spec.id} ${spec.execution} ${spec.source.url}`);return approve;}});
        t.after(()=>f.dom.window.close());
        const status=()=>f.view.document.querySelector('[role="status"]')!.textContent ?? '';
        f.send(bytes.slice(0),{data:{twPlusPackage:{type:'project',bytes:bytes.slice(0),name:'Mixed.sb3',sandboxed}}});
        assert.equal(f.button().disabled,false);
        f.view.document.querySelector<HTMLInputElement>('[data-testid="plus-package-resources"]')!.checked=true;
        f.button().click();
        await waitFor(()=>f.created()>0 || /拒否/.test(status()),status);
        return {asked,status:status(),created:f.created()};
    };
    const serve=async ()=>new Response(code);
    const done=await run(serve);
    assert.deepEqual([done.asked,done.created],[['x unsandboxed https://example.test/x.js'],1]);
    assert.match(done.status,/許可するか確認します/);
    // What the editor ran in the sandbox stays there.
    assert.deepEqual((await run(serve,true,['x'])).asked,['x sandboxed https://example.test/x.js']);
    const denied=await run(serve,false);
    assert.equal(denied.created,0);
    const missing=await run(async()=>new Response('',{status:404}));
    assert.deepEqual([missing.created,missing.asked],[0,[]]);
    assert.match(missing.status,/カスタム拡張「x」.*https:\/\/example\.test\/x\.js.*404/);
});

test('the editor\'s settings fill the form, and what the author chooses goes into the HTML only', async t => {
    const f=fixture(['twplusactorstate']);t.after(()=>f.dom.window.close());
    const zip=new Zip();
    zip.file('project.json',JSON.stringify({targets:[{isStage:true,name:'Stage',variables:{},lists:{},broadcasts:{},blocks:{},costumes:[],sounds:[],
        comments:{c:{text:'x\n{"framerate":60} // _twconfig_'}},currentCostume:0,volume:100,layerOrder:0,tempo:60,videoTransparency:50,
        videoState:'on',textToSpeechLanguage:null}],monitors:[],extensions:['twplusactorstate'],meta:{semver:'3.0.0',vm:'2.0.0',agent:'fixture'}}));
    const bytes=await zip.generateAsync({type:'arraybuffer'});
    const field=(name: string)=>f.view.document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    const find=(id: string)=>f.view.document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    f.send(bytes,{data:{twPlusPackage:{type:'project',bytes,name:'P.sb3',runtime:{width:640,height:400,framerate:24,turbo:true}}}});
    await waitFor(()=>!find('plus-package-runtime').hidden,()=>'no settings');
    assert.match(find('plus-package-runtime').textContent!,/エディターの現在の設定: ステージの大きさ 640×400、フレームレート 24、ターボモード/);
    assert.deepEqual([field('width').value,field('framerate').value,field('turbo').checked],['640','24',true]);
    (find('plus-package-resources') as HTMLInputElement).checked=true;
    // A value the browser refuses stops the generation at the field.
    field('width').value='';f.button().click();await tick();
    assert.deepEqual([f.created(),f.view.document.querySelector('details')!.open],[0,true]);
    field('width').value='600';field('greenFlag').checked=true;field('background').value='#112233';
    f.button().click();
    await waitFor(()=>!find('plus-package-download').hidden,()=>f.view.document.querySelector('[role="status"]')!.textContent!);
    const html=await f.blobs[0]!.text();
    assert.match(html,/vm\.setFramerate\(24\);/);
    assert.match(html,/return loaded\.then\(result => \{[\s\S]*vm\.setTurboMode\(true\);[\s\S]*vm\.setStageSize\(600, 400\);/);
    assert.match(html,/background-color: #112233/);assert.match(html,/green-flag-button/);
    // The link would still save the HTML made before the change.
    field('stopAll').dispatchEvent(new f.view.Event('input',{bubbles:true}));
    assert.equal(find('plus-package-download').hidden,true);
    assert.match(f.view.document.querySelector('[role="status"]')!.textContent!,/もう一度生成/);
});

test('the page makes a ZIP on request, and stops at an address it cannot allow', async t => {
    const f=fixture(['twplusactorstate']);t.after(()=>f.dom.window.close());
    const zip=new Zip();
    zip.file('project.json',JSON.stringify({targets:[{isStage:true,name:'Stage',variables:{},lists:{},broadcasts:{},blocks:{},costumes:[],sounds:[],
        comments:{},currentCostume:0,volume:100,layerOrder:0,tempo:60,videoTransparency:50,videoState:'on',textToSpeechLanguage:null}],
        monitors:[],extensions:['twplusactorstate'],meta:{semver:'3.0.0',vm:'2.0.0',agent:'fixture'}}));
    const find=<T extends HTMLElement>(id: string)=>f.view.document.querySelector<T>(`[data-testid="${id}"]`)!;
    f.send(await zip.generateAsync({type:'arraybuffer'}));
    find<HTMLInputElement>('plus-package-resources').checked=true;
    const format=find<HTMLSelectElement>('plus-package-format');
    assert.equal(find('plus-package-zip-note').hidden,true);
    format.value='zip';format.dispatchEvent(new f.view.Event('change'));
    assert.equal(find('plus-package-zip-note').hidden,false);
    const network=f.view.document.querySelector<HTMLTextAreaElement>('[name="network"]')!;
    network.value='https://api.example.com/v1';f.button().click();await tick();
    assert.equal(f.created(),0);
    assert.match(network.validationMessage,/https:\/\/api\.example\.com\/v1/);
    network.value='https://api.example.com';network.dispatchEvent(new f.view.Event('input',{bubbles:true}));
    f.button().click();
    const status=()=>f.view.document.querySelector('[role="status"]')!.textContent!;
    await waitFor(()=>!find('plus-package-download').hidden,status);
    assert.equal(find<HTMLAnchorElement>('plus-package-download').download,'Project.zip');
    assert.match(status(),/Webサイトに置いて/);
    const packed=await Zip.loadAsync(new Uint8Array(await f.blobs[0]!.arrayBuffer()));
    assert.match(await packed.file('index.html')!.async('string'),/connect-src 'self' https:\/\/api\.example\.com;/);
});
