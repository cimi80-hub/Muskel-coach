# Browser-Inferenz (Chrome, WASM, identisch zur App) vs. Node q8 auf denselben Bildern
import asyncio, json, math, sys
from playwright.async_api import async_playwright
ids=json.load(open('/tmp/diag/ids.json')); node={r['id']:r for r in json.load(open('/tmp/diag/node.json'))}
def cos(a,b): s=sum(x*y for x,y in zip(a,b)); return s/math.sqrt(sum(x*x for x in a)*sum(y*y for y in b))
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(args=['--enable-unsafe-webgpu']); pg=await b.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('http://127.0.0.1:8800/diag/page.html'); res=await pg.evaluate('ids=>runDiag(ids)', ids)
        rows=[]
        for r in res:
            n=node[r['id']]; rows.append({'id':r['id'],'truth':n['truth'],'browser':r['kcal'],'nodeQ8':n['k']['q8:png'],'nodeFp32':n['k'].get('fp32:png'),'cosEmb0':round(cos(r['emb0'],n['embQ8']),5),'confBrowser':r['conf'],'confNode':n.get('conf'),'device':r['device'],'ms':r['ms']})
        med=lambda a: sorted(a)[len(a)//2]
        S={'n':len(rows),'device':rows[0]['device'] if rows else None,'medCosEmb0_browser_vs_nodeQ8':round(med([r['cosEmb0'] for r in rows]),5),'minCos':min(r['cosEmb0'] for r in rows),'medRatio_browser_to_nodeQ8':round(med([r['browser']/r['nodeQ8'] for r in rows]),3),'medRatio_browser_to_truth':round(med([r['browser']/r['truth'] for r in rows]),3),'medAPE_browser':round(med([abs(r['browser']-r['truth'])/r['truth'] for r in rows])*100,1),'medMs':med([r['ms'] for r in rows]),'errors':errs[:3]}
        rep=json.load(open('foodscan/quant-diag-report.json')); rep['browser']={'summary':S,'rows':rows}; json.dump(rep,open('foodscan/quant-diag-report.json','w'),indent=1); print(json.dumps(S,indent=1)); await b.close()
asyncio.run(main())
