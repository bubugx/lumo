"""Small Blender constructors shared by the editable companion model."""
import bpy, math
from mathutils import Vector

def material(name, color, roughness=.65, metal=0, emission=0):
    def linear(v): return v/12.92 if v < .04045 else ((v+.055)/1.055)**2.4
    rgb=tuple(linear(int(color[i:i+2],16)/255) for i in (0,2,4))
    m=bpy.data.materials.new(name); m.diffuse_color=(*rgb,1); m.use_nodes=True
    p=m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=(*rgb,1)
    p.inputs['Roughness'].default_value=roughness
    p.inputs['Metallic'].default_value=metal
    p.inputs['Subsurface Weight'].default_value=.045 if metal==0 else 0
    if emission:
        p.inputs['Emission Color'].default_value=(*rgb,1)
        p.inputs['Emission Strength'].default_value=emission
    return m

def empty(name, loc=(0,0,0), parent=None):
    o=bpy.data.objects.new(name,None); bpy.context.collection.objects.link(o)
    o.parent=parent; o.location=loc
    return o

def ball(name, loc, scale, mat, parent=None, segments=64):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments,ring_count=48)
    o=bpy.context.object; o.name=name; o.parent=parent; o.location=loc; o.scale=scale
    o.data.materials.append(mat)
    for f in o.data.polygons: f.use_smooth=True
    return o

def curve(name, points, radius, mat, parent=None):
    c=bpy.data.curves.new(name,'CURVE'); c.dimensions='3D'; c.bevel_depth=radius; c.bevel_resolution=5
    s=c.splines.new('BEZIER'); s.bezier_points.add(len(points)-1)
    for bp,co in zip(s.bezier_points,points):
        bp.co=co; bp.handle_left_type='AUTO'; bp.handle_right_type='AUTO'
    c.use_fill_caps=True
    o=bpy.data.objects.new(name,c); bpy.context.collection.objects.link(o)
    o.parent=parent; o.data.materials.append(mat)
    return o

def limb(name, points, radii, mat, parent):
    """Rounded swept limb: smooth skin, distinct silhouette, no wrist seams."""
    from mathutils import geometry
    path=[]; widths=[]
    pts=[Vector(p) for p in points]
    for i in range(len(pts)-1):
        a=pts[max(i-1,0)]; b=pts[i]; c=pts[i+1]; d=pts[min(i+2,len(pts)-1)]
        for j in range(12):
            t=j/12
            p=.5*((2*b)+(-a+c)*t+(2*a-5*b+4*c-d)*t*t+(-a+3*b-3*c+d)*t*t*t)
            path.append(p); widths.append(radii[i]*(1-t)+radii[i+1]*t)
    path.append(pts[-1]); widths.append(radii[-1])
    # Hemispherical ends, rather than pinched tube caps.
    first=(path[1]-path[0]).normalized(); last=(path[-1]-path[-2]).normalized()
    start=[path[0]-first*widths[0]*math.cos(i*math.pi/16) for i in range(1,8)]
    end=[path[-1]+last*widths[-1]*math.sin(i*math.pi/16) for i in range(1,8)]
    start_w=[widths[0]*math.sin(i*math.pi/16) for i in range(1,8)]
    end_w=[widths[-1]*math.cos(i*math.pi/16) for i in range(1,8)]
    original_start=path[0]-first*widths[0]; original_end=path[-1]+last*widths[-1]
    path=start+path+end; widths=start_w+widths+end_w
    count=40; vertices=[]; faces=[]
    for i,p in enumerate(path):
        tangent=(path[min(i+1,len(path)-1)]-path[max(0,i-1)]).normalized()
        u=tangent.cross(Vector((0,1,0))).normalized(); v=tangent.cross(u).normalized()
        for j in range(count):
            a=math.tau*j/count
            vertices.append(tuple(p+widths[i]*(math.cos(a)*u+math.sin(a)*v*.94)))
    for i in range(len(path)-1):
        for j in range(count):
            a=i*count+j; b=i*count+(j+1)%count
            faces.append((a,b,b+count,a+count))
    vertices.extend([tuple(original_start),tuple(original_end)])
    for j in range(count):
        faces.append((len(vertices)-2,(j+1)%count,j))
        a=(len(path)-1)*count
        faces.append((a+j,a+(j+1)%count,len(vertices)-1))
    mesh=bpy.data.meshes.new(name); mesh.from_pydata(vertices,[],faces); mesh.update()
    o=bpy.data.objects.new(name,mesh); bpy.context.collection.objects.link(o); o.parent=parent
    o.data.materials.append(mat)
    for f in mesh.polygons: f.use_smooth=True
    sub=o.modifiers.new('Silky rounded surface','SUBSURF'); sub.levels=1
    return o
