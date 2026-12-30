import {renderToStaticMarkup}from'react-dom/server';
import {expect,it,vi}from'vitest';
import {DeliveryActionsCard}from'../src/pages/DeliveryActionsCard';
import {startDesktopPackage,type DeliveryActionsSnapshot}from'../src/lib/delivery-actions';
const fp='0'.repeat(64),revision='546452cd-2c1c-4562-972f-8589f3647bbc';
const snapshot:DeliveryActionsSnapshot={runId:'pack',revision,commit:'a'.repeat(40),title:'App',directory:'C:/fixture',scripts:{currentPlatform:'win32',launcherMode:'unsupported',hasScripts:false,canPreview:false},terminal:{state:'idle',logs:[]},packager:{supported:true,strategy:'verified-windows',strategyLabel:'离线 Windows 桌面程序',packageFingerprint:fp,mode:'fullstack',state:'idle',logs:[]}};
it('enables the real offline pack action independently of the legacy document-only source scan and sends its pin',async()=>{
 const html=renderToStaticMarkup(<DeliveryActionsCard runId="pack" initialSnapshot={snapshot}/>);
 expect(html).toContain('打包 Windows 桌面应用');expect(html).not.toMatch(/disabled=""[^>]*data-delivery-action="package"/);
 const req=vi.fn(async()=>Response.json(snapshot));vi.stubGlobal('fetch',req);try{await startDesktopPackage('pack',revision,fp);expect(req).toHaveBeenCalledWith('/api/runs/pack/delivery-actions/package',expect.objectContaining({method:'POST',body:JSON.stringify({revision,packageFingerprint:fp})}));}finally{vi.unstubAllGlobals();}
});