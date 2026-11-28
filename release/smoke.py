# Nach dem Release: echte Live-Adresse prüfen (GitHub Pages)
import asyncio, json, time
from playwright.async_api import async_playwright
U='https://cimi80-hub.github.io/Muskel-coach/'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(); c=await b.new_context(viewport={'width':390,'height':844})
        await c.add_init_script("localStorage.setItem('mc_lang','de');localStorage.setItem('mc_seen_ver','zzz');localStorage.setItem('mc_inst_pop',String(Date.now()));localStorage.setItem('mc_stat','0');")
        ai=[]; c.on('request',lambda r: 'fs-ai' in r.url and ai.append(r.url))
        pg=await c.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)[:200]))
        await pg.goto(U+'index.html'); await pg.wait_for_timeout(4000); t1=await pg.title()
        sw=await pg.evaluate("fetch('sw.js',{cache:'no-store'}).then(r=>r.text()).then(t=>t.slice(0,32))")
        await pg.goto(U+'ernaehrung.html'); await pg.wait_for_function('window.DMCFood&&DMCFood.ready&&window.FoodScan',timeout=90000)
        await pg.click('nav >> text=Suchen'); await pg.click('#aPhoto'); await pg.wait_for_selector('#fsGal',state='attached'); t=time.time()
        await pg.set_input_files('#fsGal','foodscan/bench-sample.jpg'); await pg.wait_for_selector('#fsAdd',timeout=600000); await pg.wait_for_timeout(2000)
        st=await pg.evaluate("({dt:FoodScan.state.dtype,dev:FoodScan.state.device,M4:!!FoodScan.state.M4,conf:null})"); tot=await pg.inner_text('#fsTot')
        r={'index':t1,'sw':sw,'scan_s':round(time.time()-t,1),'state':st,'total':tot,'aiRequests':len(ai),'errors':errs[:5]}
        print(json.dumps(r,ensure_ascii=False)); await b.close()
        assert 'v102' in sw and st['dt']=='uint8' and st['M4'] and not ai and not errs, r
asyncio.run(main())
