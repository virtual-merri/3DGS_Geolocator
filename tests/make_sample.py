"""Synthetic Y-up 3DGS PLY (NOT a PortalCam capture) with known feature positions."""
import numpy as np, sys
rng = np.random.default_rng(7)
def quat(n):
    q = rng.normal(size=(n,4)); return q/np.linalg.norm(q,axis=1)[:,None]
parts=[]
def add(pos,col,s,a=0.98,flat=False):
    n=len(pos); sc=np.full((n,3),np.log(s)); q=np.tile([1,0,0,0],(n,1)).astype(float)
    if flat: sc[:,1]=np.log(s*0.15)
    else:
        q=quat(n); sc+=rng.uniform(-0.5,0.5,(n,3))
    parts.append((pos,np.clip(col+rng.normal(0,0.02,(n,3)),0,1),sc,q,np.full(n,np.log(a/(1-a)))))
def box(x0,x1,y0,y1,z0,z1,col,step,s):
    g=lambda a,b: np.arange(a,b+1e-9,step)
    for axis,vals in ((0,(x0,x1)),(2,(z0,z1)),(1,(y1,))):
        r=[g(x0,x1),g(y0,y1),g(z0,z1)]
        for v in vals:
            r2=list(r); r2[axis]=np.array([v])
            p=np.array(np.meshgrid(*r2)).reshape(3,-1).T
            add(p+rng.normal(0,0.01,p.shape),np.array(col),s)
# ground y=0
x,z=np.meshgrid(np.arange(-20,20,0.12),np.arange(-15,15,0.12)); p=np.stack([x.ravel(),np.zeros(x.size),z.ravel()],1)
tile=((np.floor(p[:,0]/2)+np.floor(p[:,2]/2))%2)[:,None]
add(p,0.32+0.1*tile,0.09,flat=True)
box(-10,2,0,5,-8,0,(0.7,0.35,0.25),0.12,0.08)
box(4,12,0,3,2,9,(0.25,0.45,0.65),0.12,0.08)
# feature blobs (the things a user clicks)
features={"A":(-15.0,6.0,-11.0),"B":(16.0,6.0,-9.0),"C":(13.0,6.0,11.0),"D":(-14.0,6.0,9.0)}
for (name,f),c in zip(features.items(),[(1,0,0),(0,1,0),(0,0,1),(1,1,0)]):
    d=rng.normal(size=(300,3)); d/=np.linalg.norm(d,axis=1)[:,None]
    add(np.array(f)+d*0.2*rng.random((300,1)),np.array(c,float),0.06)
pos,col,sc,q,op=[np.concatenate(v) for v in zip(*parts)]
n=len(pos)
names=['x','y','z','nx','ny','nz','f_dc_0','f_dc_1','f_dc_2']+[f'f_rest_{i}' for i in range(45)]+['opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3']
dt=[(k,'<f4') for k in names]+[('segment_id','u1')]
v=np.zeros(n,dtype=dt)
for i,k in enumerate('xyz'): v[k]=pos[:,i]
v['ny']=1
for i in range(3): v[f'f_dc_{i}']=(col[:,i]-0.5)/0.28209479177387814; v[f'scale_{i}']=sc[:,i]
for i in range(45): v[f'f_rest_{i}']=rng.normal(0,0.04,n)
for i in range(4): v[f'rot_{i}']=q[:,i]
v['opacity']=op; v['segment_id']=rng.integers(0,200,n)
with open(sys.argv[1],'wb') as f:
    f.write(('ply\nformat binary_little_endian 1.0\ncomment synthetic test scene, Y up\nelement vertex %d\n'%n+''.join(f'property float {k}\n' for k in names)+'property uchar segment_id\nend_header\n').encode()); f.write(v.tobytes())
print(n,'gaussians')
