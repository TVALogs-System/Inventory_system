import openpyxl,json,re,datetime as dt
A='/mnt/user-data/attachments/f51fda54-81af-5807-bad5-37932f53a3e5/'
clean=lambda s:re.sub(r'[ ​ \s]+',' ',str(s if s is not None else '')).strip()
wb=openpyxl.load_workbook(A+'6abc45c6-XNT_CitiPower.xlsx',data_only=True)
prods=[]
for r in wb['DATA'].iter_rows(min_row=2,values_only=True):
    if r[1] and r[9]=='CitiPower':
        n=lambda v:float(v) if isinstance(v,(int,float)) else 0
        prods.append(dict(code=clean(r[1]),name=clean(r[3]),unit=clean(r[4]),cbm=n(r[5]),kg=n(r[6]),plt=n(r[7]),cat=clean(r[10]) or 'CTP'))
canon={p['code'].lower():p['code'] for p in prods}
def mv(n):
    out=[]
    for r in wb[n].iter_rows(min_row=3,values_only=True):
        if r[0] is None or not hasattr(r[0],'year') or not r[3]:continue
        c=canon.get(clean(r[3]).lower())
        if not c:raise SystemExit('Mã lạ '+repr(r[3]))
        note=' · '.join(x for x in (clean(r[16]),clean(r[17])) if x)
        nn=lambda v:(float(v) if isinstance(v,(int,float)) else 0)
        out.append(dict(date=r[0].strftime('%d/%m/%Y'),code=c,qty=r[10],note=note,specCbm=nn(r[7]),specKg=nn(r[8]),specPlt=nn(r[9]),cbm=nn(r[11]),kg=nn(r[12]),pallet=nn(r[13])))
    return out
loc=[]
for r in openpyxl.load_workbook(A+'33759437-DS_V__tr_.xlsx',data_only=True)['LOCATION'].iter_rows(min_row=3,values_only=True):
    if r[0] and r[0]!='Location':loc.append(dict(code=clean(r[0]).upper(),zone=clean(r[1])))
ton={}
for r in wb['TON_KHO'].iter_rows(min_row=9,values_only=True):
    if r[1] and isinstance(r[0],(int,float)):
        c=canon.get(clean(r[1]).lower());ton[c]=dict(open=r[5] or 0,inn=r[9] or 0,out=r[13] or 0,end=r[17] or 0)
json.dump(dict(prods=prods,nhap=mv('NHAP'),xuat=mv('XUAT'),loc=loc,ton=ton),open('src.json','w'),ensure_ascii=False)
print(len(prods),len(mv('NHAP')),len(mv('XUAT')),len(loc),len(ton),[p for p in prods if p['code'].lower().startswith('pallet')])
