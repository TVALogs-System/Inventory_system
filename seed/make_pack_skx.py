import openpyxl,json,re
A='/mnt/user-data/attachments/f51fda54-81af-5807-bad5-37932f53a3e5/'
clean=lambda s:re.sub(r'\s+',' ',str(s if s is not None else '')).strip()
wb=openpyxl.load_workbook(A+'14a7d2d2-XNT_SKX.xlsm',data_only=True,read_only=True)
prods=[];seen={};dups=[]
for r in wb['DATA'].iter_rows(min_row=2,values_only=True):
    if not r[0]:continue
    c=clean(r[0])
    if c.lower() in seen:dups.append(c);continue
    seen[c.lower()]=1
    try:kg=float(r[3])
    except:kg=0
    lot=clean(r[4]) if r[4] not in (None,0,'0') else ''
    prods.append(dict(cat='Khác',code=c,name=clean(r[1]) or c,unit=clean(r[2]) or 'Bao',kg=kg,cbm=0,plt=0,lot=lot))
def N(name,uom='',price=0,src='manual',kids=None):
    d=dict(name=name,uom=uom,price=price,src=src)
    if kids:d['kids']=kids
    return d
tariff=[
 N('THUÊ KHO — STORAGE',kids=[
  N('Thuê kho tháng kế tiếp','m2/tháng',87000,'fx_dt_thue'),
  N('Thuê kho phát sinh trong tháng','m2/tháng',87000,'fx_dt_phatsinh'),
  N('Tiền điện',kids=[N('Giờ bình thường','Kwh',2887,'elec_bt'),N('Giờ cao điểm','Kwh',5025,'elec_cd'),N('Giờ thấp điểm','Kwh',1609,'elec_td')])]),
 N('DỊCH VỤ KHO',kids=[
  N('Nhập hàng — Inbound',kids=[N('Nhập thường (không tính cont làm sạch)','tấn',50000,'inx_ton'),N('Nhập cont xá','tấn',190000),N('Nhập cont làm sạch','cont',3000000,'inc_cont'),N('Nhập hàng kho lạnh','tấn',75000),N('Làm sạch không lưu kho','cont',3000000)]),
  N('Xuất hàng — Outbound','tấn',55000,'out_ton'),
  N('Chi phí khác',kids=[N('Phí đảo hàng','tấn',50000,'turn_ton'),N('Phí xé nhãn ghi tên','tem',500,'xe_qty'),N('Phí dán tem','tem',200,'tem_qty'),N('Phí bãi xe','tháng',1200000)]),
  N('Phí quản lý','m2/tháng',12000,'fx_dt_quanly'),
  N('Overtime handling — Làm hàng ngoài giờ',kids=[
   N('Thứ 2 - Thứ 7 (17h đến 22h)','giờ/người',72000),N('Xuất hàng ngoài giờ (150% phí làm hàng)','tấn',108000),
   N('Tăng ca theo giờ ngày chủ nhật','giờ',144000),N('Tăng ca làm sạch cont sau 19h','giờ',550000),
   N('Công nhật phát sinh','người',550000),N('Tăng ca ngày thường (150%)','giờ',108000),
   N('Nhập hàng cân cỏ bao 25kg','tấn',190000),N('Nhập hàng cân cỏ bao jumbo','tấn',120000)])])]
name='Công ty Cp Dinh dưỡng SKX'
pack=dict(app='tva-pack',version=1,
 customer=dict(code='SKX',name=name,legal=name,addr='62 Nguyễn Văn Đậu, Phường Gia Định, Tp.Hồ Chí Minh',mst='0313283123',phone='',email='',repSex='Ông',rep='',repTitle='',expCode='Có',cycStart='1',palletOut='Không',allowNeg='Có'),
 products=prods,locations=[],orders=dict(nhap=[],xuat=[]),
 bill=dict(mode='all',
  consts=[dict(name='Diện tích thuê kho tháng kế tiếp (m2)',key='dt_thue',val=1020),dict(name='Diện tích thuê phát sinh trong tháng (m2)',key='dt_phatsinh',val=1561.95),dict(name='Diện tích tính phí quản lý (m2)',key='dt_quanly',val=2581.95)],
  tariff=tariff,
  vat=[dict(rate=10,paths=['0.0','0.1']),dict(rate=8,paths=['0.2','1'])]))
json.dump(pack,open('goi_du_lieu_SKX.json','w'),ensure_ascii=False)
print(len(prods),'sp; trùng mã bỏ:',len(dups),dups[:5])
