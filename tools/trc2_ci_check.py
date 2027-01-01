import json, re, subprocess, tempfile, sys
from pathlib import Path
from html.parser import HTMLParser
class Parser(HTMLParser):
    def __init__(self): super().__init__(); self.ids=set(); self.scripts=[]; self.active=False; self.text=''; self.attrs={}
    def handle_starttag(self,tag,attrs):
        d=dict(attrs)
        if d.get('id'): self.ids.add(d['id'])
        if tag=='script': self.active=True; self.text=''; self.attrs=d
    def handle_data(self,data):
        if self.active: self.text+=data
    def handle_endtag(self,tag):
        if tag=='script' and self.active: self.scripts.append((self.attrs,self.text)); self.active=False
root=Path('.'); candidates=[p for p in root.glob('*.html') if p.is_file() and ('Gemini' in p.name or p.name=='index.html')]
results=[]
for p in candidates:
    text=p.read_text(encoding='utf-8-sig',errors='replace'); parser=Parser(); parser.feed(text)
    tests={'html_document': bool(re.search(r'</html\s*>',text,re.I)), 'shop_console': 'console-workspace' in parser.ids, 'repair_orders': 'console-tab-orders' in parser.ids}
    if 'Estimate_V4_LOCAL_TEST' in p.name:
        tests.update({'v4_marker':'TRC2_ESTIMATE_V4_INTEGRATION' in text,'v4_tab':'trc-estimate-v4-tab' in text,'estimate_print':'printEst' in text,'diagnostic_print':'printDiag' in text})
    for i,(attrs,body) in enumerate(parser.scripts):
        if not body.strip() or attrs.get('src') or attrs.get('type') in ('application/json','importmap'): continue
        suffix='.mjs' if attrs.get('type')=='module' else '.js'
        with tempfile.NamedTemporaryFile('w',suffix=suffix,delete=False,encoding='utf-8') as tmp: tmp.write(body); name=tmp.name
        try: r=subprocess.run(['node','--check',name],capture_output=True,text=True,timeout=20); tests[f'js_syntax_{i}']=r.returncode==0
        finally: Path(name).unlink(missing_ok=True)
    results.append({'file':p.name,'checks':tests})
if not candidates: results.append({'file':None,'checks':{'source_html_found':False}})
workflow=Path('repair-order-workflow.js')
workflow_checks={}
if workflow.is_file():
    syntax=subprocess.run(['node','--check',str(workflow)],capture_output=True,text=True,timeout=20)
    workflow_checks['workflow_js_syntax']=syntax.returncode==0
    unit=subprocess.run(['node','--test','tests/repair-order-workflow.test.js'],capture_output=True,text=True,timeout=60)
    workflow_checks['workflow_unit_tests']=unit.returncode==0
else:
    workflow_checks.update({'workflow_js_syntax':False,'workflow_unit_tests':False})
results.append({'file':workflow.name,'checks':workflow_checks})
Path('TRC2_CI_Report.json').write_text(json.dumps(results,indent=2),encoding='utf-8')
for item in results:
    for name,ok in item['checks'].items(): print(('PASS' if ok else 'FAIL'),item['file'],name)
sys.exit(1 if any(not ok for x in results for ok in x['checks'].values()) else 0)
