# WallFrame

Turn your home into a gallery of your own photos, in mixed reality on Meta Quest 3.

WallFrame is a WebXR app: open it in the **Meta Quest Browser**, add photos, tap **Enter your gallery**,
and hang framed pictures on the real walls of your room. Photos stay where you put them between sessions.

## Try it

1. On your Quest 3, open the GitHub Pages URL for this repo in the Meta Quest Browser.
2. Tap **Add photos** (pick from the headset) or **Add sample art**.
3. Tap **Enter your gallery** and allow access to spatial data when asked.

Walls come from your Quest's **Space Setup** (Settings → Physical Space → Space Setup).
Without it, photos float in front of you instead.

## Controls

| Action | Controller | Hands |
| --- | --- | --- |
| Hang the next photo | Trigger while pointing at a wall | Pinch |
| Swap the picture in a frame (keeps place, size, style) | Quick trigger click on it | Quick pinch |
| Move a photo | Hold trigger on it and slide (moves only after 3 cm, so clicks don't shift it) | Pinch and hold |
| Resize | Thumbstick up/down on a photo (or on the preview) | – |
| Lock / unlock aspect ratio | Click thumbstick on a photo. Unlocked: ↕ height, ↔ width; the photo is cropped to fill the frame | – |
| Reset to the photo's shape | Hold thumbstick click on a photo | – |
| Change a photo's frame | A / X while pointing at it (black, walnut, white, gold, thin metal, canvas, frameless) | – |
| Push in / pull out | Hold grip on a photo + thumbstick up/down | – |
| Pick the next photo | Away from photos: thumbstick left/right, or A / X | – |
| Take a photo down | B / Y while pointing at it | – |
| Undo (repeatable) | B / Y while not pointing at a photo | – |

## Scenes

A scene is a saved layout of photos on your walls. On the home page you can create an empty scene,
duplicate the current one to try a variation, rename, delete, and pick which scene to enter. Each scene
remembers positions, sizes and frames independently. Duplicated photos borrow the original's saved
anchor until they get their own the first time the copy is entered, so deleting the original is safe.

## How it works

- `src/xr.js`: the mixed reality session, input and placement logic. Each hung photo gets a WebXR
  **anchor** made persistent with `requestPersistentHandle()`, so it reappears on the same spot next time.
- `src/planes.js`: turns WebXR **plane detection** (flat Space Setup walls) and **mesh detection**
  (Quest 3's 3D room scan) into invisible surfaces for aiming. The mesh catches recesses and ledges the
  flat walls miss; where both agree, the flat wall is used so photos hang straight. Windows and doors are skipped.
- `src/photos.js`: imports and downscales photos (max 2048 px), generates sample art, builds textures.
- `src/scenes.js`: scene list, duplication and the active scene.
- `src/storage.js`: IndexedDB storage for photos, scenes and placements. Everything stays on the device.
- `vendor/heic2any.min.js`: [heic2any](https://github.com/alexcorvi/heic2any) (MIT), loaded only to convert iPhone HEIC photos.
- `vendor/three.module.min.js`: [three.js](https://threejs.org) r170 (MIT), vendored so there is no build step.

## Develop locally

Any static server works:

```sh
python3 -m http.server 8000
```

To test on a desktop browser, open `http://localhost:8000/?emulate`. This loads Meta's
[IWER](https://github.com/meta-quest/immersive-web-emulation-runtime) WebXR emulator.

## Roadmap

- Google Photos via the Photos Picker API
- Frame styles, gallery lighting and museum-style labels
- Auto-hang an album across a wall
- Hand gestures for resizing and removing
