---
name: explain-a-change
description: Make a short silent explainer video for a waiting Change and attach it, so the Owner can watch what changes. Use after workspace_commit and before /cynap-propose, when a Change is hard to follow from text, or when the human asks for a video of a Change. Optional, never required.
---

# explain-a-change: a short video beside the written overview

You write four to eight small animated scenes as web pages, the plugin's renderer turns them into one
silent MP4 with captions and a poster on this machine, and you upload the three files to the Change.
The Owner sees "Watch how it works" on the Change page.

It is optional. The Owner approves the Change the same way with or without it, and watching is never
an approval. Skip it when the overview already says everything in two sentences.

**You get one video per Change.** Once attached it cannot be replaced, and a reported one cannot be
followed by another. To change it you make a new commit, which is a new Change. So look at every
scene before you upload.

## 1. Check this machine

```sh
node "${CLAUDE_PLUGIN_ROOT}/explainer/render.mjs" --check
```

If something is missing, the answer names it and gives the install command. Show the human that
command and let them decide. Do not install anything on your own.

Also run `/cynap-tools` once. If `work_media_presign` and `work_media_attach` are not listed, this
connection cannot attach videos: tell the human and stop.

## 2. Take the facts from the overview

Read the Change's `change_overview`. Every statement in the video comes from it. If the overview does
not say something the Owner needs, the overview is what is wrong: fix that first, with a new commit.

Tell one story: what happens today, what will happen after it goes live, and what the Owner needs to
know (what stays the same, what people still do themselves). Write to the Owner in plain words, with
no file names, no field names and no technical terms.

## 3. Only invented data, on every scene

- **Never** show a real customer, person, amount, message or record. Not blurred, not shortened.
- **Never** use a picture of the live portal, of another company's product, or of a
  `/cynap-preview` result. A preview works on copies of real records.
- Invent the names and numbers you draw, or use a picture of a `/cynap-render` Fixture render, whose
  sample data you also invented (see the `fixture-render` skill).
- No logos of other companies and no real people.

You state this in writing when you upload (step 7), and so does the human you work for.

## 4. Write the storyboard and the scenes

Work in `.cynap/explainer/<first 12 characters of the commit>/` inside the working directory. Nothing
in `.cynap/` is ever pushed. Start from the shipped sample, which is a complete example:

```sh
mkdir -p .cynap/explainer
cp -R "${CLAUDE_PLUGIN_ROOT}/explainer/sample" .cynap/explainer/<commit-12>
```

`storyboard.json`:

```json
{
  "title": "Quote follow-ups",
  "fps": 30,
  "stills_source": "none",
  "scenes": [
    { "file": "1-what.html", "seconds": 8, "caption": "This Change adds one thing: a quote that gets no reply for three days gets a follow-up message." }
  ]
}
```

- `title`: the name of the Change, shown at the top of every scene.
- `scenes`: 4 to 8, each 7 to 10 seconds. 30 to 45 seconds in all is a good length; 90 is the limit.
- `caption`: one line per scene, at most 130 characters and 15 per second, with no `<` or `&`. The
  video has no sound, and the captions are also the transcript. Somebody who only reads them must
  still get the whole story.
- Write scenes and captions in English: only Latin letters work for now, and other letters are refused.
- `stills_source`: `"none"` when every scene is drawn, `"fixture_render"` when any scene shows a
  picture of a Fixture render. Put the pictures beside the scenes and use `/scene/<name>.png`.

Each scene is one page with the same head as the sample and one `<main class="scene">`:

| Piece | How |
|---|---|
| Heading | `<div class="head"><p class="kicker">Today</p><h1>One short sentence</h1></div>` |
| Card, list | `.card`; `.card.rows` with a `.line` or `.point` per row |
| Steps with arrows | `.flow` holding `.step` (one may be `.step.now`) and `<i data-arrow>` between them |
| Before and after | `.columns` holding `.panel.quiet` and `.panel.strong` |
| Status | `.pill`, `.pill.wait`, `.pill.good` |
| One thing replaces another | `.swap` with a `data-out` child and a `data-in="fade"` child |
| Bar | `<div class="bar" style="--value: .6; --at: 1"><i></i></div>` |
| Counted number | `<span data-count="0:12" style="--at: 1; --for: 1.5">12</span>` |
| Check mark | `<i data-check style="--at: 1"></i>` |
| Icon | `<i data-icon="document"></i>`: document, message, clock, person, list, pencil, calendar, bell, search, link |
| Picture | `<img class="still" src="/scene/list.png" alt="">` |

Motion: `data-in` with `--at` (seconds into the scene) makes a piece arrive; `data-out` with
`--until` makes it leave. Bring pieces in one at a time, in reading order, and let the last one arrive
at least 2.5 seconds before the scene ends. Do not restyle the template: every explainer should look
like the same calm product.

Keep it still where you can. At most 3 words on screen per second of scene, and nothing below 30
pixels, because the Owner often watches it at a third of its size.

A scene can load only its own folder and the template. The renderer refuses the network, other files,
timers, the clock and random numbers, so the same input always gives the same video. For motion the
template cannot express, define `window.seek = (t) => { ... }` and draw the state at second `t`.

## 5. Look before you render

```sh
node "${CLAUDE_PLUGIN_ROOT}/explainer/render.mjs" --storyboard <dir>/storyboard.json --out <dir>/out --stills
```

It draws one picture per scene, and one more just before a `data-out` piece leaves it, and names layout problems: text off the frame, cut off, overlapping,
too small, too faint, in letters the fonts do not have, under the captions, arriving too late, or too much to read. Fix each one.

Then **open every picture yourself** and check what a program cannot: is it true, is it clear without
the caption, does anything look real that must be invented? One round of fixes is normal. If it still
looks poor after that, show the human instead of polishing on.

## 6. Render

The same command without `--stills`. It takes about half a minute for 45 seconds of video. The last
line it prints is JSON with the size and SHA-256 of `video.mp4`, `captions.vtt` and `poster.png`.
A code other than `ok` comes with what to do next.

## 7. Ask, then upload

**Never upload without a clear yes from the human in this conversation, for this video.** Give them
the path of `video.mp4` to watch, and ask with these words, filled in:

> This video will be attached to Change `<sha>` in `<org>`. Everybody who may approve this
> Change will be able to watch it. It cannot be replaced afterwards. By saying yes you confirm two things: it shows no live personal data,
> and its pictures come from `<nothing but drawings | a Fixture render with invented data>`. The
> confirmation is stored with your name. Shall I upload it?

If they cannot confirm both, do not upload. A yes to something else, or from earlier, does not count.

Then, with the values the renderer printed:

1. `work_media_presign` for `video`:

   ```json
   {
     "subject": { "kind": "change", "sha": "<64-character commit>" },
     "profile": "explainer-video/v1",
     "part": "video",
     "contentType": "video/mp4",
     "sizeBytes": 1913364,
     "sha256": "<from the renderer>"
   }
   ```

   Keep the `mediaId` it returns.
2. Upload the file within five minutes, with every header from `requiredHeaders`:

   ```sh
   curl --fail --silent --show-error -X PUT -T <dir>/out/video.mp4 -H '<name>: <value>' '<url>'
   ```

   Never print, save or share the link: whoever has it can upload until it expires. If the upload fails, or the link
   expired, ask for a new link for the same part with the same `mediaId`.
3. The same two steps for `captions` (`text/vtt`) and `poster` (`image/png`), sending the `mediaId`.
4. `work_media_attach` once:

   ```json
   {
     "subject": { "kind": "change", "sha": "<64-character commit>" },
     "profile": "explainer-video/v1",
     "mediaId": "<from step 1>",
     "parts": {
       "video": { "sizeBytes": 1913364, "sha256": "<...>" },
       "captions": { "sizeBytes": 649, "sha256": "<...>" },
       "poster": { "sizeBytes": 82996, "sha256": "<...>" }
     },
     "attestation": { "stills_source": "none", "no_live_personal_data": true }
   }
   ```

   `stills_source` is the storyboard's value. Never change it to get past a refusal.

On `ok: true`, tell the human the video is on the Change page and go on with `/cynap-propose`.

## When it is refused

Show the human the code and what it means. **Never send the same bytes again after a refusal about the
bytes**: they are refused every time. Only the codes marked "send it again" may be repeated, once.

| Code | What it means | Next step |
|---|---|---|
| `media_not_author` | Somebody else committed this Change. Only its author may attach a video. | Stop. Ask the person who committed it to do it. |
| `media_subject_closed` | The Change is already live, declined or removed. | Stop. It can no longer get a video. |
| `media_subject_unavailable` | The Change is not on this workspace's chain, or its state or author could not be read. | Check the commit with `/cynap-status`. If it is right, try again later. |
| `media_already_attached` | This Change already has its video, or had one that was reported. | Stop. A different video needs a new commit. |
| `media_too_many_uploads` | Too many files were uploaded for this Change. | Stop for today. Unused uploads are cleared within two days. |
| `media_part_invalid` | The type or size does not fit. | Send the values the renderer printed. If they were right, render again and tell the human. |
| `media_part_missing` | A file was not uploaded, or more than 23 hours ago. | Upload that part again with the same `mediaId`, then attach. |
| `media_part_mismatch` | The uploaded file is not the one you described. | Upload the file the renderer wrote, unchanged, with its own size and SHA-256. |
| `media_video_invalid` | The video is not in the accepted form. | Render again with the shipped renderer. Never convert or edit the file. |
| `media_video_too_long` | The video is longer than 90 seconds. | Shorten the storyboard and render again. |
| `media_ai_mark_missing` | The "Made with AI" mark is missing or changed. | Render again and upload that file untouched. Something edited it. |
| `media_image_invalid` | The poster is not an accepted PNG. | Render again. |
| `media_captions_invalid` | The captions are not plain captions, or run past the video. | Fix the captions in the storyboard, not in the file, and render again. |
| `media_captions_letters` | A caption has letters a video cannot show yet. | Write the captions in English, in Latin letters, and render again. |
| `media_captions_leaked_id` | A caption holds something that looks like an internal field name. | Say it in the Owner's words in the storyboard, and render again. |
| `media_attestation_missing` | The confirmation is missing or not in the exact form. | Ask the human the question in step 7 again. Never fill it in for them. |
| `media_attach_conflict` | Two writes met at the same moment. | Send it again, unchanged. |
| `media_journal_failed` | The video is attached, but its record was not written. | Send it again, unchanged. That completes it. |
| `media_unavailable` | The storage could not be reached. Nothing changed. | Send it again, unchanged, after a minute. |

After a new render the digests change, so start again at step 7: show the human the new video, get a
new yes, and use a new `mediaId` by leaving it out of the first `work_media_presign`. If the second
try is refused as well, stop and tell the human. The Change works without a video.
