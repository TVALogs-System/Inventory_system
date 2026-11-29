import json
S=json.load(open('src.json'))
def fmt(x,d=4):
    if not x:return ''
    return str(int(round(x))) if abs(x-round(x))<1e-9 else ('%.*f'%(d,x)).rstrip('0').rstrip('.')
CUT=(2000,1,1)
def keep(d):
    dd,mm,yy=map(int,d.split('/'));return (yy,mm,dd)>=CUT
def orders(rows,kind):
    by={}
    for r in rows:
        if keep(r['date']):by.setdefault(r['date'],[]).append(r)
    out=[]
    for d,items in by.items():
        no=('NK-' if kind=='nhap' else 'XK-')+'CTP-'+d.replace('/','')
        out.append(dict(orderNo=no,date=d,note='',lines=[dict(code=i['code'],qty=fmt(i['qty'],4),note=i['note'],specCbm=fmt(i['specCbm']),specPlt=fmt(i['specPlt']),cbm=fmt(i['cbm']),weight=fmt(i['kg']),pallet=fmt(i['pallet'])) for i in items]))
    return out
def N(name,uom='',price=0,src='manual',kids=None):
    d=dict(name=name,uom=uom,price=price,src=src)
    if kids:d['kids']=kids
    return d
tariff=[
 N('Phí thuê kho',kids=[N('Thuê kho tháng kế tiếp','M2',110000,'fx_dt_thue'),N('Thuê kho phát sinh trong tháng','M2',110000)]),
 N('Dịch vụ kho',kids=[
  N('Nhập hàng (Inbound)',kids=[N('Nhập kho pallet','Pallet',30000,'in_plt'),N('Nhập kho M3','M3',35000),N('Nhập hàng tính theo tấn','Tấn',55000),N('Phí phân loại hàng nhập xá (nếu có)','Kiện',2000)]),
  N('Xuất hàng (Outbound)',kids=[N('Xuất kho pallet','Pallet',30000,'out_plt'),N('Xuất kho M3','M3',35000),N('Xuất kho theo tấn','Tấn',60000),N('Phí soạn hàng xuất xá (nếu có)','Kiện',3000),N('Phí kiểm đếm linh kiện kèm hàng — vật tư <10kg','Cái',500),N('Phí kiểm đếm linh kiện kèm hàng — vật tư >10kg','Cái',1000)]),
  N('Phí quản lý','M2/Tháng',10000,'fx_dt_quanly'),
  N('Chi phí khác',kids=[N('Phí xé nhãn','Cái',250,'xe_qty'),N('Phí dán tem','Cái',500,'tem_qty'),N('Phí quấn màng PE','Cái',3000,'mang_plt'),N('Thuê pallet','Cái/Tháng',15000)]),
  N('Làm hàng ngoài giờ (Overtime)',kids=[N('Tăng ca thứ 2 – thứ 7 (150% phí làm hàng)','Giờ/Người',0),N('Chủ nhật (200% phí làm hàng)','Giờ/Người',0),N('Ngày lễ (300% phí làm hàng)','Giờ/Người',0)])])]
pack=dict(app='tva-pack',version=1,
 customer=dict(code='CTP',name='CÔNG TY CỔ PHẦN CƯỜNG THỊNH POWER',legal='CÔNG TY CỔ PHẦN CƯỜNG THỊNH POWER',addr='Số 7/14, Đường Cây Da, Khu Phố Tân Phú 1, Phường Tân Đông Hiệp, TP Hồ Chí Minh, Việt Nam',mst='',phone='',email='',repSex='Ông',rep='',repTitle='',expCode='Không',cycStart='1',palletOut='Không',allowNeg='Có'),
 products=[dict(cat='Khác',code=p['code'],name=p['name'],unit=p['unit'],kg=p['kg'],cbm=p['cbm'],plt=p['plt']) for p in S['prods']],
 locations=[dict(code=l['code']) for l in S['loc']],
 orders=dict(nhap=orders(S['nhap'],'nhap'),xuat=orders(S['xuat'],'xuat')),
 bill=dict(mode='all',consts=[dict(name='Diện tích thuê kho tháng kế tiếp (m2)',key='dt_thue',val=400),dict(name='Diện tích tính phí quản lý (m2)',key='dt_quanly',val=300)],tariff=tariff,vat=[dict(rate=10,paths=['0']),dict(rate=8,paths=['1'])]),
 expect={c:v['end'] for c,v in S['ton'].items()})
json.dump(pack,open('goi_du_lieu_CitiPower.json','w'),ensure_ascii=False)
print(len(pack['orders']['nhap']),len(pack['orders']['xuat']),len(pack['products']),len(pack['locations']),len(pack['expect']))
