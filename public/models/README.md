# Adding 3D models

Any .glb file can become a choice in the room designer.

1. Download a model as **GLB** (for example from https://www.sloyd.ai/free-3d-models, no account needed).
2. Upload the .glb file into this folder (`public/models`) on GitHub.
3. Add an entry to `catalog.json` (copy one of the existing entries):
   - `key`: a short unique id, lower-case letters, numbers and dashes
   - `label`: the name visitors see
   - `file`: the file name you uploaded
   - `slot`: `"decor"` (a corner decoration, visitors can pick up to 3) or `"center"` (the middle of the room)
   - `height`: how tall it should be in the room. The character is about 1.6 tall and the room is 10 wide.
   - optional `rotate` (degrees, to turn it so it faces the right way), `radius` (how much floor it blocks), `yOffset`
   - `credit`: `title`, `author` and `url` of the model's page. The site lists these credits automatically.
4. Commit. The option appears once the server restarts and the file is there. Entries whose file is missing are ignored.

Sloyd's free models are CC BY 4.0: free for commercial use, but you must credit the creator, name Sloyd, and
link the licence. The site's "Credits" section does this for every model listed in `catalog.json`.
Tip: keep each file small (under about 2 MB) so rooms load quickly.
