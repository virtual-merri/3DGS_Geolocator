"""Builds small synthetic LCC2 folders (SPZ v3, SOG v2, SOG v3) from the sample PLY, following the published specs."""
import numpy as np, gzip, struct, json, os, io, zipfile
from PIL import Image
raw=open('tests/out/sample_yup.ply','rb').read(); h,d=raw.split(b'end_header\n',1)
f=[l.split() for l in h.decode().splitlines() if l.startswith('property')]
v=np.frombuffer(d,dtype=[(x[2],'<f4' if x[1]=='float' else 'u1') for x in f])
n=len(v); half=n//2
P=np.stack([v[k] for k in 'xyz'],1).astype(float)
S=np.stack([v[f'scale_{i}'] for i in range(3)],1); DC=np.stack([v[f'f_dc_{i}'] for i in range(3)],1)
A=1/(1+np.exp(-v['opacity'].astype(float)))
Q=np.stack([v[f'rot_{i}'] for i in range(4)],1).astype(float); Q/=np.linalg.norm(Q,axis=1)[:,None]  # wxyz
SH=np.stack([v[f'f_rest_{c*15+k}'] for k in range(15) for c in range(3)],1).reshape(n,15,3)
u8=lambda a: np.clip(np.round(a),0,255).astype(np.uint8)
def spz(i):
    m=len(i); fr=12
    pos=np.round(P[i]*(1<<fr)).astype(np.int32).astype('<u4').reshape(-1).view(np.uint8).reshape(-1,4)[:,:3].tobytes()
    q=Q[i][:,[1,2,3,0]]; big=np.argmax(np.abs(q),1); q=q*np.sign(q[np.arange(m),big])[:,None]
    words=np.zeros(m,np.uint64)
    for r in range(m):
        c=int(big[r])
        for k in range(4):
            if k!=big[r]:
                c=(c<<10)|(int(q[r,k]<0)<<9)|int(min(511,round(abs(q[r,k])*np.sqrt(2)*511)))
        words[r]=c
    body=struct.pack('<IIIBBBB',0x5053474e,3,m,3,fr,0,0)+pos+u8(A[i]*255).tobytes()+u8((DC[i]*0.15+0.5)*255).tobytes()+u8((S[i]+10)*16).tobytes()+words.astype('<u4').tobytes()+u8(SH[i]*128+128).tobytes()
    return gzip.compress(body,1)
def webp(a,w):
    hgt=int(np.ceil(len(a)/w)); img=np.zeros((hgt*w,4),np.uint8); img[:,3]=255; img[:len(a),:a.shape[1]]=a
    b=io.BytesIO(); Image.fromarray(img.reshape(hgt,w,4),'RGBA').save(b,'WEBP',lossless=True,exact=True); return b.getvalue()
def book(a):
    cb=np.linspace(a.min(),a.max(),256); return cb, u8((a-a.min())/(a.max()-a.min())*255)
def sog(i,ver):
    m=len(i); w=256
    L=np.sign(P[i])*np.log1p(np.abs(P[i])); lo,hi=L.min(0),L.max(0); x=np.round((L-lo)/(hi-lo)*65535).astype(np.uint32)
    scb,si=book(S[i]); ccb,ci=book(DC[i])
    q=Q[i]
    if ver==3:
        q=q*np.where(q[:,:1]<0,-1,1); ang=np.arccos(np.clip(q[:,0],-1,1)); vn=np.linalg.norm(q[:,1:],axis=1)
        p=q[:,1:]/np.maximum(vn,1e-12)[:,None]*(ang/(np.pi/2))[:,None]; quat=u8(p*127+128); alpha=u8(np.sqrt(A[i])*204)
    else:
        big=np.argmax(np.abs(q),1); q=q*np.sign(q[np.arange(m),big])[:,None]
        rest=np.array([np.delete(q[r],big[r]) for r in range(m)]); quat=np.column_stack([u8((rest/np.sqrt(2)+0.5)*255),(252+big).astype(np.uint8)]); alpha=u8(A[i]*255)
    # SH palette: 512 entries of 15 coefficients
    pal=SH[i][:512]; hcb,hi_=book(pal); labels=np.arange(m)%len(pal)
    cent=np.zeros((int(np.ceil(len(pal)/64))*64*15,3),np.uint8); cent[:len(pal)*15]=hi_.reshape(-1,3)
    lab=np.column_stack([labels&255,(labels>>8)&255,(labels>>16)&255]).astype(np.uint8)
    files={'means_l.webp':webp(u8(x&255),w),'means_u.webp':webp(u8(x>>8),w),'scales.webp':webp(si,w),'quats.webp':webp(quat,w),
      'sh0.webp':webp(np.column_stack([ci,alpha]),w),'shN_centroids.webp':webp(cent,64*15),'shN_labels.webp':webp(lab,w)}
    meta={'version':ver,'count':m,'means':{'mins':lo.tolist(),'maxs':hi.tolist(),'files':['means_l.webp','means_u.webp']},
      'scales':{'codebook':scb.tolist(),'files':['scales.webp']},'quats':{'files':['quats.webp']},'sh0':{'codebook':ccb.tolist(),'files':['sh0.webp']},
      'shN':{'count':len(pal),'bands':3,'codebook':hcb.tolist(),'files':['shN_centroids.webp','shN_labels.webp']}}
    b=io.BytesIO()
    with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('meta.json',json.dumps(meta))
        for k,val in files.items(): z.writestr(k,val)
    return b.getvalue(), pal, labels
for kind in ('spz','sog2','sog3'):
    root=f'tests/out/lcc2_{kind}/scene'; os.makedirs(root+'/data/3dgs',exist_ok=True)
    ext='spz' if kind=='spz' else 'sog'; nodes=[]; names=[]
    # one merged file holding two leaf nodes, plus a coarse parent level that must be ignored
    idx=np.arange(n); coarse=np.arange(0,n,10)
    for fi,(nm,ii) in enumerate((('fine',idx),('coarse',coarse))):
        blob=spz(ii) if kind=='spz' else sog(ii,int(kind[-1]))[0]
        open(f'{root}/data/3dgs/{nm}.{ext}','wb').write(blob); names.append(f'data/3dgs/{nm}.{ext}')
    leaf=lambda i,s,c:{'id':f'0-{i}','childNum':0,'child':[],'data':{'3dgs':{'name':0,'start':s,'count':c}}}
    meta={'version':'0.0.3','name':f'demo_{kind}','splatType':'.'+ext,'totalSplats':n+len(coarse),'lodSplats':[n,len(coarse)],'totalLevels':2,
      'root':{'id':'0','splatFiles':names,'data':{'3dgs':{'name':1,'start':0,'count':len(coarse)}},'childNum':2,'child':[leaf(0,0,half),leaf(1,half,n-half)]}}
    json.dump(meta,open(f'{root}/demo_{kind}.lcc2','w'))
    print(kind,'written')
