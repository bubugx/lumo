"""Lumo, an original pebble-shaped wizard companion with articulated mitten hands."""
import bpy, math, os, sys
from mathutils import Vector
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0,os.path.join(ROOT,'scripts'))
from mascot_common import material, empty, ball, curve, limb
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete(use_global=False)
white=material('Porcelain · warm pearl','F1F1EB',.34)
shadow=material('Porcelain · soft joint','DADFE6',.45)
visor=material('Display · midnight glass','182B3B',.24,.12)
rim=material('Display rim · silver mist','CFD9DD',.31,.25)
purple=material('Hat · soft indigo','7975D5',.65)
teal=material('Hat lining · sea glass','82CFCF',.55)
band=material('Hat band · deep violet','5552A7',.6)
jade=material('AI jade · eye light','96F1DF',.24,.1,1.6)
gold=material('Magic · warm gold','F9D993',.35,.3,.1)
lavender=material('Cheek · violet','C4ACEA',.6)
stem=material('Wand · deep periwinkle','6971B5',.4,.25)
rig=empty('LumoRoot')
# One continuous rounded pebble, without a separate head or neck.
ball('Body · floating porcelain pebble',(0,.035,.93),(.655,.46,.815),white,rig,96)
# A curved rounded display follows the front of the pebble.
def panel(name,width,height,depth,loc,mat):
    # superellipse with curved front so corners remain seated on the body
    verts=[]; faces=[]; rings=14; count=96; n=3.4
    for j in range(rings+1):
        r=j/rings
        for i in range(count):
            a=math.tau*i/count
            x=width*r*math.copysign(abs(math.cos(a))**(2/n),math.cos(a))
            z=height*r*math.copysign(abs(math.sin(a))**(2/n),math.sin(a))
            y=depth+.64*x*x+.10*z*z
            verts.append((x,y,z))
    for j in range(rings):
        for i in range(count):
            a=j*count+i; b=j*count+(i+1)%count
            faces.append((a,a+count,b+count,b))
    mesh=bpy.data.meshes.new(name); mesh.from_pydata(verts,[],faces); mesh.update()
    o=bpy.data.objects.new(name,mesh); bpy.context.collection.objects.link(o); o.parent=rig; o.location=loc; o.data.materials.append(mat)
    for f in mesh.polygons:f.use_smooth=True
    solid=o.modifiers.new('Glass thickness','SOLIDIFY'); solid.thickness=.012
    bevel=o.modifiers.new('Soft display edge','BEVEL'); bevel.width=.014; bevel.segments=3
    return o
panel('Display · fine pearl rim',.523,.333,-.482,(0,0,1.18),rim)
panel('Display · curved midnight glass',.49,.301,-.496,(0,0,1.18),visor)
# Simple luminous eyes. No copied iris/letter design.
for side in (-1,1):
    eye=empty('EyeLeft' if side<0 else 'EyeRight',(side*.21,-.475,1.23),rig)
    ball('Eye · soft luminous pill',(0,0,0),(.047,.015,.082),jade,eye,48)
    ball('Cheek · tiny violet light',(side*.30,-.416,1.08),(.038,.010,.018),lavender,rig,40)
curve('Face · quiet smile',[(-.066,-.502,1.102),(0,-.51,1.075),(.066,-.502,1.102)],.009,jade,rig)
# Original chest spark, four unequal soft rays rather than the reference's M.
for angle,length in [(0,.062),(math.pi/2,.081)]:
    p=ball('Chest · guiding spark',(0,-.414,.66),(.023,.012,length),teal,rig,40); p.rotation_euler.y=angle
ball('Chest · spark core',(0,-.431,.66),(.026,.009,.026),jade,rig,32)
# A compact folded cap with a contrasting underside and a small orbit pin.
hat=empty('HatPivot',(-.015,.025,1.68),rig); hat.rotation_euler.y=-.11
ball('Hat · sea glass underside',(0,0,-.013),(.751,.483,.069),teal,hat,96)
ball('Hat · soft indigo brim',(0,.008,.021),(.747,.48,.071),purple,hat,96)
# Smooth asymmetrical crown, bent to one side instead of a rigid triangle.
verts=[];faces=[];N=64
profile=[((-.015,.025,.035),.51),((-.015,.035,.12),.47),((.015,.06,.28),.36),((.10,.07,.46),.25),((.25,.065,.61),.145),((.405,.02,.615),.075),((.47,-.025,.525),.025),((.475,-.03,.50),.002)]
for j,(center,r) in enumerate(profile):
    # Orient the rings along the bend. Horizontal rings folded back through each
    # other near the tip, leaving the silhouette looking cut off.
    before=Vector(profile[max(0,j-1)][0]);after=Vector(profile[min(len(profile)-1,j+1)][0])
    tangent=(after-before).normalized()
    u=Vector((0,1,0)).cross(tangent).normalized();v=tangent.cross(u).normalized()
    if j==0: u=Vector((1,0,0));v=Vector((0,1,0))
    for i in range(N):
        a=math.tau*i/N;point=Vector(center)+r*math.cos(a)*u+r*.80*math.sin(a)*v;verts.append(tuple(point))
for j in range(len(profile)-1):
    for i in range(N):
        a=j*N+i;b=j*N+(i+1)%N;faces.append((a,b,b+N,a+N))
faces.extend([tuple(range(N-1,-1,-1)),tuple(range((len(profile)-1)*N,len(profile)*N))])
mesh=bpy.data.meshes.new('Folded cap');mesh.from_pydata(verts,[],faces);mesh.update()
o=bpy.data.objects.new('Hat · folded crown',mesh);bpy.context.collection.objects.link(o);o.parent=hat;o.data.materials.append(purple)
for f in mesh.polygons:f.use_smooth=True
sub=o.modifiers.new('Soft fabric curve','SUBSURF');sub.levels=2
ball('Hat · deep ribbon',(-.015,-.005,.105),(.48,.388,.065),band,hat,96)
# An orbital brooch is distinct from the supplied star pin.
ball('Hat · orbit jewel',(-.20,-.362,.19),(.047,.018,.047),gold,hat,48)
curve('Hat · orbit arc',[(-.275,-.35,.17),(-.23,-.38,.23),(-.145,-.36,.20)],.009,teal,hat)
# Compact curved arms with shoulder pivots hidden inside the body.
left=empty('ArmLeftPivot',(-.56,.01,1.04),rig)
limb('ArmLeft · greeting',[(0,0,0),(-.15,-.02,-.12),(-.27,-.12,-.05),(-.29,-.23,.13)],[.10,.105,.11,.135],white,left)
right=empty('ArmRightPivot',(.56,.01,1.02),rig)
limb('ArmRight · wand grip',[(0,0,0),(.15,-.015,-.15),(.28,-.14,-.10),(.30,-.27,.045)],[.10,.105,.11,.135],white,right)
# Little cuff rings read as articulated joints, while the mitten stays a single form.
ball('Cuff · left',(-.275,-.195,.065),(.122,.115,.043),teal,left)
ball('Cuff · right',(.287,-.20,-.02),(.117,.11,.036),teal,right)
wand=empty('WandPivot',(.30,-.26,.09),right)
curve('Wand · single stem',[(0,0,-.11),(.18,0,.57)],.015,stem,wand)
# Rounded diamond lantern, rather than another five-point star.
ball('WandCore',(.18,-.008,.57),(.065,.034,.095),jade,wand,48)
for a in [-1,1]:
    curve('Wand · gold lantern arc',[(.18,0,.68),(.18+a*.085,.006,.57),(.18,0,.46)],.012,gold,wand)
# A shallow base accent keeps the floating shape legible.
ball('Base · soft sea glass light',(0,.035,.145),(.24,.20,.022),teal,rig)
world=bpy.data.worlds.new('Soft neutral studio');world.use_nodes=True
world.node_tree.nodes['Background'].inputs[0].default_value=(.83,.83,.83,1)
world.node_tree.nodes['Background'].inputs[1].default_value=.45;bpy.context.scene.world=world
for name,loc,power,size in [('Key',(-3,-4,6),450,4),('Fill',(4,-2,3),160,3),('Rim',(1,3,4),350,3)]:
    bpy.ops.object.light_add(type='AREA',location=loc);o=bpy.context.object;o.name=name;o.data.energy=power;o.data.shape='DISK';o.data.size=size
    o.rotation_euler=(Vector((0,0,1.2))-o.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.object.camera_add(location=(.25,-10,2.9));cam=bpy.context.object;cam.name='Lumo portrait'
cam.rotation_euler=(Vector((0,0,1.2))-cam.location).to_track_quat('-Z','Y').to_euler();cam.data.type='ORTHO';cam.data.ortho_scale=2.85;bpy.context.scene.camera=cam
scene=bpy.context.scene;scene.render.engine='CYCLES';scene.cycles.samples=96;scene.cycles.use_denoising=True
scene.render.resolution_x=1100;scene.render.resolution_y=1100;scene.render.resolution_percentage=100;scene.render.film_transparent=True
scene.view_settings.view_transform='AgX';scene.view_settings.look='AgX - Medium High Contrast'
refpath='/var/folders/11/qw6gw6z56j3gzzrn5cx5984m0000gn/T/codex-clipboard-aff6ce25-7ba6-46d3-9259-92f9bfb959d0.png'
if os.path.exists(refpath):
    ref=bpy.data.collections.new('User supplied inspiration · viewport only');scene.collection.children.link(ref)
    im=bpy.data.images.load(refpath);im.pack();o=bpy.data.objects.new('Inspiration',None);ref.objects.link(o);o.empty_display_type='IMAGE';o.data=im;o.empty_display_size=3;o.location=(-3.5,.5,1.4);o.rotation_euler=(math.pi/2,0,0);o.hide_render=True
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type=='VIEW_3D':
            area.spaces.active.overlay.show_overlays=False;area.spaces.active.region_3d.view_perspective='CAMERA';area.spaces.active.shading.type='MATERIAL'
bpy.ops.wm.save_as_mainfile(filepath=ROOT+'/assets/lumo.blend')
bpy.ops.object.select_all(action='DESELECT')
def select_tree(o):
    o.select_set(True)
    for ch in o.children: select_tree(ch)
select_tree(rig)
# Keep the saved Blender source editable, but bake mesh modifiers explicitly
# for the runtime asset. The glTF exporter can otherwise retain the coarse cap.
for obj in list(bpy.context.selected_objects):
    if obj.type != 'MESH': continue
    bpy.context.view_layer.objects.active=obj
    for modifier in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=modifier.name)
bpy.ops.export_scene.gltf(filepath=ROOT+'/public/mascot/lumo.glb',export_format='GLB',use_selection=True,export_apply=True,export_cameras=False,export_lights=False)
scene.render.filepath=ROOT+'/public/mascot/lumo.png';bpy.ops.render.render(write_still=True)
cam.location=(0,-10,1.7);cam.rotation_euler=(Vector((0,0,1.2))-cam.location).to_track_quat('-Z','Y').to_euler()
scene.render.filepath=ROOT+'/assets/lumo-front.png';bpy.ops.render.render(write_still=True)
cam.location=(4,-8,2.7);cam.rotation_euler=(Vector((0,0,1.2))-cam.location).to_track_quat('-Z','Y').to_euler()
scene.render.filepath=ROOT+'/assets/lumo-side.png';bpy.ops.render.render(write_still=True)
