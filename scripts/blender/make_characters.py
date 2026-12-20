"""
Makes the player's two bodies with MakeHuman's Blender add-on (MPFB), for
scripts/build-character.mjs. Run it with Blender 4.2 or later, with MPFB
installed and its "makehuman_system_assets" pack (CC0) added:

    blender -b --python scripts/blender/make_characters.py -- assets-src/mpfb

Writes body_male.glb and body_female.glb there: the body with eyes, brows and
lashes, every hair style in HAIR as its own mesh, and MPFB's "game_engine"
skeleton, whose bone names match the animation clips'. No clothes: the build
makes a plain shirt and shorts from the body itself, so the game can colour
them.
"""
import importlib
import json
import os
import sys

import bpy


def mpfb(module, name):
    # Blender extensions live under a package name that isn't known in advance.
    for key in list(sys.modules):
        if key.endswith(module):
            return getattr(importlib.import_module(key), name)
    raise RuntimeError(f"MPFB is not installed ({module} not found)")


HumanService = mpfb("mpfb.services.humanservice", "HumanService")
AssetService = mpfb("mpfb.services.assetservice", "AssetService")
ExportService = mpfb("mpfb.services.exportservice", "ExportService")
ObjectService = mpfb("mpfb.services.objectservice", "ObjectService")
TargetService = mpfb("mpfb.services.targetservice", "TargetService")
HumanProps = mpfb("mpfb.entities.objectproperties", "HumanObjectProperties")

# Proportions of a fit adult who works outdoors. 0.5 is MakeHuman's average.
BODIES = {
    "male": {"gender": 1.0, "age": 0.45, "muscle": 0.62, "weight": 0.48, "height": 0.62, "proportions": 0.8, "skin": "young_caucasian_male"},
    "female": {"gender": 0.0, "age": 0.42, "muscle": 0.55, "weight": 0.45, "height": 0.58, "proportions": 0.8, "skin": "young_caucasian_female"},
}
FACE = [("eyes", "low-poly.mhclo", "Eyes"), ("eyebrows", "eyebrow001.mhclo", "Eyebrows"), ("eyelashes", "eyelashes01.mhclo", "Eyelashes")]
# Hair style id in the game → MakeHuman hair asset.
HAIR = {"short": "short02", "buzzed": "short04", "ponytail": "ponytail01", "bob": "bob01", "long": "long01", "braids": "braid01", "afro": "afro01"}


def make(body, cfg, out_dir):
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    human = HumanService.create_human()
    for key in ("gender", "age", "muscle", "weight", "height", "proportions"):
        HumanProps.set_value(key, cfg[key], entity_reference=human)
    TargetService.reapply_macro_details(human)
    HumanService.set_character_skin(AssetService.find_asset_absolute_path(cfg["skin"] + ".mhmat", asset_subdir="skins"), human, skin_type="GAMEENGINE")
    HumanService.add_builtin_rig(human, "game_engine")
    for subdir, name, kind in FACE:
        HumanService.add_mhclo_asset(AssetService.find_asset_absolute_path(name, asset_subdir=subdir), human, asset_type=kind, material_type="GAMEENGINE")
    for style, name in HAIR.items():
        path = AssetService.find_asset_absolute_path(name + ".mhclo", asset_subdir="hair")
        if path is None:
            raise RuntimeError(f"hair {name} not found: add the makehuman_system_assets pack")
        HumanService.add_mhclo_asset(path, human, asset_type="Hair", material_type="GAMEENGINE")
    root = ExportService.create_character_copy(human, name_suffix="")
    base = ObjectService.find_object_of_type_amongst_nearest_relatives(root, "Basemesh")
    ExportService.bake_modifiers_remove_helpers(base, bake_masks=True, bake_subdiv=False, remove_helpers=True, also_proxy=True)
    # The body's shape is a stack of shape keys: bake it into the mesh, or the export
    # carries the plain base mesh plus morph targets (and the build would read the base).
    for child in ObjectService.get_list_of_children(root):
        if child.type == "MESH" and child.data.shape_keys:
            bpy.ops.object.select_all(action="DESELECT")
            child.select_set(True)
            bpy.context.view_layer.objects.active = child
            bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
    # Name the parts for the build: hair meshes after the game's style ids.
    hair_ids = {v: k for k, v in HAIR.items()}
    for child in ObjectService.get_list_of_children(root):
        if child.type != "MESH":
            continue
        for asset, style in hair_ids.items():
            if asset in child.name:
                child.name = "hair_" + style
    bpy.ops.object.select_all(action="DESELECT")
    root.select_set(True)
    for child in ObjectService.get_list_of_children(root):
        child.select_set(True)
    bpy.context.view_layer.objects.active = root
    out = os.path.join(out_dir, f"body_{body}.glb")
    bpy.ops.export_scene.gltf(filepath=out, use_selection=True, export_animations=False, export_yup=True, export_image_format="JPEG")
    print(f"MADE {out}: " + json.dumps(sorted(c.name for c in ObjectService.get_list_of_children(root))))


out_dir = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "assets-src/mpfb"
os.makedirs(out_dir, exist_ok=True)
only = sys.argv[sys.argv.index("--") + 2:] if "--" in sys.argv else []
for body, cfg in BODIES.items():
    if not only or body in only:
        make(body, cfg, out_dir)
