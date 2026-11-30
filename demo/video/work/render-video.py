#!/usr/bin/env python3
"""Render Gatekeeper demo video (PIL frames + ffmpeg concat).

Honest-footage rules baked in:
- The terminal transcript is the REAL timestamped output of the live
  kill run (demo/transcript-kill-run.jsonl, run 20261129-014124-1pbwh):
  the command, the 5 output lines, and their real relative timing.
- The kill response is the REAL HTTP 200 body from demo/kill-run-result.json.
- The trace lines are the REAL events of traces/20261129-014124-1pbwh.jsonl
  (long lines wrapped for display only; text unchanged).
- The unit-test tail is the REAL output of `node --test tests/*.test.mjs`
  (demo/unit-tests-output.txt).
- The evidence card cites the REAL completed twin run
  (20261129-014100-00o0x), the REAL posted comment id, and the REAL fix
  branch commit — the killed run itself posted nothing (stopped before
  the act phase, by design) and the card says so.
- No API key appears anywhere. No dashboard footage (headless VM).
"""
import json
import os
import subprocess
import textwrap

from PIL import Image, ImageDraw, ImageFont

ROOT = "/home/hatch/workspace/agentware-72h/demo/video"
GK = "/home/hatch/workspace/agentware-72h"
AUDIO = os.path.join(ROOT, "audio")
FRAMES = os.path.join(ROOT, "frames")
WORK = os.path.join(ROOT, "work")
W, H = 1920, 1080
MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
SANS = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
SANS_B = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

BG = (13, 17, 23)
BAR = (22, 27, 34)
FG = (201, 209, 217)
CMD = (255, 255, 255)
PROMPT = (74, 222, 128)
MUTED = (100, 116, 139)
ACCENT = (56, 189, 248)
GREEN = (74, 222, 128)
AMBER = (240, 180, 41)
RED = (248, 81, 73)


def font(path, size):
    return ImageFont.truetype(path, size)


def audio_dur(path):
    out = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", path], text=True).strip()
    return float(out)


def wrap_lines(lines, width=96):
    out = []
    for ln in lines:
        if ln == "":
            out.append("")
        elif len(ln) <= width:
            out.append(ln)
        else:
            out.extend(textwrap.wrap(ln, width=width,
                                     subsequent_indent="  ",
                                     break_long_words=False,
                                     break_on_hyphens=False) or [""])
    return out


class Terminal:
    """A scrolling terminal viewport (last N lines visible)."""

    def __init__(self, title="gatekeeper — live run"):
        self.title = title
        self.lines = []
        self.f_mono = font(MONO, 30)
        self.f_mono_b = font(MONO, 30)
        self.f_title = font(SANS_B, 26)
        self.line_h = 44
        self.x0, self.y0 = 80, 118
        self.max_lines = 20

    def add(self, text, color=FG, bold=False):
        for ln in wrap_lines([text]):
            self.lines.append((ln, color, bold))

    def add_cmd(self, cmd):
        # Wrap long commands (continuation lines align under the command,
        # no second "$ " prompt) so nothing runs off the right edge.
        wrapped = textwrap.wrap("$ " + cmd, width=96,
                                subsequent_indent="   ",
                                break_long_words=False,
                                break_on_hyphens=False) or ["$ " + cmd]
        self.lines.append((wrapped[0], None, True))
        for ln in wrapped[1:]:
            self.lines.append((ln, CMD, True))

    def render(self):
        img = Image.new("RGB", (W, H), BG)
        d = ImageDraw.Draw(img)
        d.rectangle([0, 0, W, 64], fill=BAR)
        for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
            d.ellipse([36 + i * 34, 22, 58 + i * 34, 44], fill=c)
        d.text((150, 18), self.title, font=self.f_title, fill=(150, 160, 175))
        y = self.y0
        for text, color, bold in self.lines[-self.max_lines:]:
            if color is None:
                d.text((self.x0, y), "$ ", font=self.f_mono_b, fill=PROMPT)
                d.text((self.x0 + 40, y), text[2:], font=self.f_mono_b, fill=CMD)
            else:
                d.text((self.x0, y), text, font=self.f_mono_b if bold else self.f_mono,
                       fill=color)
            y += self.line_h
        return img


def card(title, subtitle=None, footer=None, accent=ACCENT, title_size=92):
    img = Image.new("RGB", (W, H), (15, 23, 42))
    d = ImageDraw.Draw(img)
    d.polygon([(0, 880), (1920, 760), (1920, 1080), (0, 1080)], fill=(30, 41, 59))
    d.rectangle([0, 500, 14, 620], fill=accent)
    f_t = font(SANS_B, title_size)
    d.text((110, 420), title, font=f_t, fill=(255, 255, 255))
    if subtitle:
        f_s = font(SANS, 42)
        lines = textwrap.wrap(subtitle, width=58)
        y = 560
        for ln in lines:
            d.text((110, y), ln, font=f_s, fill=(203, 213, 225))
            y += 58
    if footer:
        d.text((110, 960), footer, font=font(SANS, 28), fill=MUTED)
    return img


def evidence_card():
    img = Image.new("RGB", (W, H), (15, 23, 42))
    d = ImageDraw.Draw(img)
    d.polygon([(0, 880), (1920, 760), (1920, 1080), (0, 1080)], fill=(30, 41, 59))
    d.text((110, 90), "THE SAME AGENT, UNINTERRUPTED",
           font=font(SANS_B, 44), fill=(255, 255, 255))
    rows = [
        ("Twin run 20261129-014100-00o0x — completed, exit 0",
         "Groq gpt-oss-20b · firewall 4 quarantined · 1 risky / 2 safe"),
        ("Tests on the PR head: FAIL (npm test, 4467 ms)",
         "The eval() test fails — the agent was right to flag it."),
        ("Summary comment posted on PR #1",
         "issuecomment-7248993812"),
        ("Draft fix branch created",
         "gatekeeper/fix-1-00o0x · fd43ddb"),
    ]
    y = 220
    for head, sub in rows:
        d.text((110, y), head, font=font(SANS_B, 40), fill=(255, 255, 255))
        d.text((110, y + 52), sub, font=font(SANS, 32), fill=(203, 213, 225))
        y += 140
    d.text((110, 960),
           "The killed run stopped before acting — by design. Its twin shows what happens when it finishes.",
           font=font(SANS, 28), fill=MUTED)
    return img


def save_frames(scene, steps):
    sdir = os.path.join(FRAMES, scene)
    os.makedirs(sdir, exist_ok=True)
    lst = os.path.join(sdir, "concat.txt")
    with open(lst, "w") as fh:
        for i, (img, dur) in enumerate(steps):
            p = os.path.join(sdir, f"f{i:04d}.png")
            img.save(p)
            fh.write(f"file '{p}'\n")
            fh.write(f"duration {dur:.3f}\n")
        p = os.path.join(sdir, f"f{len(steps):04d}.png")
        steps[-1][0].save(p)
        fh.write(f"file '{p}'\n")
    return lst


def type_steps(term, cmd, type_s=0.07):
    steps = []
    cur = ""
    for ch in cmd:
        cur += ch
        t2 = Terminal(term.title)
        t2.lines = list(term.lines)
        t2.add_cmd(cur)
        steps.append((t2.render(), type_s))
    term.add_cmd(cmd)
    return steps


def out_steps(term, lines, line_s=0.14):
    steps = []
    for ln in lines:
        term.add(ln[0], ln[1] if len(ln) > 1 else FG, ln[2] if len(ln) > 2 else False)
        steps.append((term.render(), line_s))
    return steps


def hold(term_or_img, dur):
    img = term_or_img.render() if isinstance(term_or_img, Terminal) else term_or_img
    return [(img, dur)]


def build_scene(scene, audio, steps, tail=0.5):
    adur = audio_dur(audio)
    target = adur + tail
    total = sum(d for _, d in steps)
    if total < target:
        steps = steps + hold(steps[-1][0], target - total + 0.3)
    lst = save_frames(scene, steps)
    out = os.path.join(ROOT, f"{scene}.mp4")
    cmd = ["ffmpeg", "-y", "-v", "error",
           "-f", "concat", "-safe", "0", "-i", lst,
           "-i", audio,
           "-vf", "fps=30,format=yuv420p",
           "-map", "0:v", "-map", "1:a",
           "-c:v", "libx264", "-preset", "medium", "-crf", "20",
           "-c:a", "aac", "-b:a", "160k",
           "-t", f"{target:.3f}", out]
    subprocess.run(cmd, check=True)
    got = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", out], text=True).strip()
    print(f"{scene}: target {target:.2f}s -> {out} ({got}s)")
    return out


# ---------------- real transcripts ----------------
RUN_CMD = ("python3 harness/run-live.py --pr "
           "https://github.com/jajanb923-netizen/gatekeeper-test-repo/pull/1 --dry-run")

with open(os.path.join(GK, "demo/transcript-kill-run.jsonl")) as fh:
    TRANSCRIPT = [json.loads(ln) for ln in fh if ln.strip()]

KILL_CMD = "curl -X POST http://127.0.0.1:8787/kill"
with open(os.path.join(GK, "demo/kill-run-result.json")) as fh:
    KILL_RESP = json.loads(fh.read())["kill"]["response"]

with open(os.path.join(GK, "traces/20261129-014124-1pbwh.jsonl")) as fh:
    TRACE_LINES = [ln.rstrip("\n") for ln in fh if ln.strip()]

with open(os.path.join(GK, "demo/unit-tests-output.txt")) as fh:
    TEST_TAIL = [ln.rstrip("\n") for ln in fh][-8:]


def main():
    os.makedirs(FRAMES, exist_ok=True)

    # Scene 1 — title card
    s1 = [(card("Gatekeeper",
                "Autonomous PR triage — one real unattended run, live against a real pull request.",
                "Agentware 2026 · Track T5 — Developer Workflow"),
           audio_dur(os.path.join(AUDIO, "scene1.mp3")) + 0.5)]
    build_scene("scene1", os.path.join(AUDIO, "scene1.mp3"), s1)

    # Scene 2 — the live run (real transcript, real timing gaps)
    t = Terminal()
    steps = type_steps(t, RUN_CMD)
    prev = 0.0
    for entry in TRANSCRIPT[:4]:  # up to "classified:" (kill line is scene 3)
        gap = max(0.15, entry["t"] - prev)
        prev = entry["t"]
        color = AMBER if "firewall" in entry["line"] else (GREEN if "classified" in entry["line"] else FG)
        t.add(entry["line"], color)
        steps.append((t.render(), gap))
    build_scene("scene2", os.path.join(AUDIO, "scene2.mp3"), steps)

    # Scene 3 — the kill, from a second terminal (real curl + real 200 body)
    t2 = Terminal("kill switch — second terminal")
    steps = type_steps(t2, KILL_CMD)
    steps += out_steps(t2, [(KILL_RESP, GREEN)])
    steps += [(card("Exit code 3 — killed, not crashed",
                    "The monitor answers 200 only after the run has actually stopped. In-flight work cancelled, trace flushed, sandbox cleaned up.",
                    "Kill fired ~2 s after classification, mid-sandbox.",
                    accent=RED), 3.0)]
    build_scene("scene3", os.path.join(AUDIO, "scene3.mp3"), steps)

    # Scene 3b — back on the agent terminal: the KILLED line (real)
    kill_line = TRANSCRIPT[4]["line"]
    t.add(kill_line, RED, True)
    steps = [(t.render(), audio_dur(os.path.join(AUDIO, "scene3b.mp3")) + 0.5)]
    build_scene("scene3b", os.path.join(AUDIO, "scene3b.mp3"), steps)

    # Scene 4 — the trace (real .jsonl lines, wrapped for display only)
    t3 = Terminal("trace — cat traces/20261129-014124-1pbwh.jsonl")
    steps = type_steps(t3, "cat traces/20261129-014124-1pbwh.jsonl")
    steps += out_steps(t3, [(ln,) for ln in TRACE_LINES], line_s=0.35)
    build_scene("scene4", os.path.join(AUDIO, "scene4.mp3"), steps)

    # Scene 5 — evidence card (completed twin run)
    s5 = [(evidence_card(), audio_dur(os.path.join(AUDIO, "scene5.mp3")) + 0.5)]
    build_scene("scene5", os.path.join(AUDIO, "scene5.mp3"), s5)

    # Scene 6 — unit tests (real output tail)
    t4 = Terminal()
    steps = type_steps(t4, "node --test tests/*.test.mjs")
    steps += out_steps(t4, [(ln,) for ln in TEST_TAIL])
    build_scene("scene6", os.path.join(AUDIO, "scene6.mp3"), steps)

    # Scene 7 — closing card
    s7 = [(card("Gatekeeper",
                "github.com/jajanb923-netizen/gatekeeper-agentware",
                "Built for the Agentware 72-Hour Hackathon — Track T5. 41 tests · 0 dependencies · $0.00.",
                accent=GREEN), audio_dur(os.path.join(AUDIO, "scene7.mp3")) + 0.5)]
    build_scene("scene7", os.path.join(AUDIO, "scene7.mp3"), s7)

    # Final concat
    inputs = [os.path.join(ROOT, f"scene{i}.mp4")
              for i in ["1", "2", "3", "3b", "4", "5", "6", "7"]]
    lst = os.path.join(ROOT, "final_concat.txt")
    with open(lst, "w") as fh:
        for p in inputs:
            fh.write(f"file '{p}'\n")
    final = os.path.join(ROOT, "gatekeeper-demo.mp4")
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
                    "-i", lst, "-c", "copy", final], check=True)
    dur = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", final], text=True).strip()
    print(f"FINAL: {final} duration={dur}s")


if __name__ == "__main__":
    main()
