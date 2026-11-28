# Browser-Inferenz (Chrome wie in der App): WASM/WebGPU × q8/fp16 vs. Node – inkl. WebGPU-Selbsttest (Rückfall auf WASM)
import asyncio, json, math
from playwright.async_api import async_playwright
ids=json.load(open('/tmp/diag/ids.json')); node={r['id']:r for r in json.load(open('/tmp/diag/node.json'))}
def cos(a,b): s=sum(x*y for x,y in zip(a,b)); return s/math.sqrt(sum(x*x for x in a)*sum(y*y for y in b))
med=lambda a: sorted(a)[len(a)//2] if a else None
async def run(p, dev, dt, n):
    b=await p.chromium.launch(args=['--enable-unsafe-webgpu','--enable-features=Vulkan']); pg=await b.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    try:
        await pg.goto(f'http://127.0.0.1:8800/diag/page.html?dev={dev}&dt={dt}'); res=await pg.evaluate('ids=>runDiag(ids)', ids[:n])
    except Exception as e:
        await b.close(); return {'error':str(e)[:200]}
    await b.close(); rows=[]
    for r in res:
        nd=node[r['id']]; rows.append({'id':r['id'],'truth':nd['truth'],'browser':r['kcal'],'nodeQ8':nd['k']['q8:png'],'nodeU8':nd['k'].get('uint8:png'),'cosEmb0_vs_nodeQ8':round(cos(r['emb0'],nd['embQ8']),4),'cosEmb0_vs_nodeU8':round(cos(r['emb0'],nd['embU8']),4),'conf':r['conf'],'device':r['device'],'dtype':r['dtype'],'ms':r['ms']})
    return {'n':len(rows),'device':rows[0]['device'] if rows else None,'dtype':rows[0]['dtype'] if rows else None,'medCos_vs_nodeQ8':med([r['cosEmb0_vs_nodeQ8'] for r in rows]),'medRatio_to_nodeQ8':round(med([r['browser']/max(1,r['nodeQ8']) for r in rows]),3),'medCos_vs_nodeU8':med([r['cosEmb0_vs_nodeU8'] for r in rows]),'medRatio_to_nodeU8':round(med([r['browser']/max(1,r['nodeU8']) for r in rows]),3),'medRatio_to_truth':round(med([r['browser']/r['truth'] for r in rows]),3),'medAPE':round(med([abs(r['browser']-r['truth'])/r['truth'] for r in rows])*100,1),'medMs':med([r['ms'] for r in rows]),'errors':errs[:2],'rows':rows}
async def main():
    async with async_playwright() as p:
        out={}
        for dev,dt,n in [('wasm','uint8',23),('webgpu','uint8',8),('wasm','q8',8)]:
            out[dev+':'+dt]=await run(p,dev,dt,n); print(dev,dt,json.dumps({k:v for k,v in out[dev+':'+dt].items() if k!='rows'}))
        rep=json.load(open('foodscan/quant-diag-report.json')); rep['browser']=out; json.dump(rep,open('foodscan/quant-diag-report.json','w'),indent=1)
asyncio.run(main())
