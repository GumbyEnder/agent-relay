/**
 * A song's name is genre / primary instrument / vocals or instrumental (songNames.ts; owner, 23 December 2026), it is
 * settled before the song is made, and the music maker is told the same three things.
 *   npx tsx scripts/test-song-names.ts
 */
import assert from "node:assert/strict";
import { fileTitleOf } from "../src/lib/buzzy/fileNames";
import { isSongFile, planSong, songBrief, songFile, songTitle, songTitleOf, songWords } from "../src/lib/buzzy/songNames";

let n = 0;
const ok = (name: string, got: unknown, want: unknown) => { assert.deepEqual(got, want, name); n++; };

// What a request says itself.
const W = (s: string) => { const w = songWords(s); return [w.genre, w.instrument, w.vocals]; };
ok("all three", W("A calm lo-fi beat with a soft piano, no vocals"), ["Lo-fi", "piano", false]);
ok("the solo one is the main one", W("Orchestral-electronic, 96 BPM, strings enter 0:12, solo cello 0:00-0:12, synth bass 0:30"), ["Orchestral", "cello", null]);
ok("sung", W("a country song about trucks sung by a woman, with banjo"), ["Country", "banjo", true]);
ok("ordinary words are not genres", W("a song about my house, my country and a day in March"), ["", "", null]);
ok("nor is a pop-up", W("music for my pop-up shop"), ["", "", null]);
ok("a word inside a word doesn't count", W("a tune for the organisers of the bandstand"), ["", "", null]);
ok("r&b", W("smooth R&B with electric guitar and vocals"), ["R&B", "electric guitar", true]);
ok("without a voice", W("jazz without any singing, saxophone"), ["Jazz", "saxophone", false]);
ok("rock and roll", W("Rock and roll, electric guitars"), ["Rock", "electric guitar", null]);
ok("the choir sings", W("a gospel choir with organ"), ["Gospel", "organ", true]);
const sung = (s: string) => songWords(s).vocals;
ok("an instrumental break doesn't silence the singer", [sung("a sung ballad with an instrumental break"), sung("Structure: Verse 0:00-0:12; Instrumental break 0:12-0:20. Vocals by a tenor.")], [true, true]);
ok("no drums is not no vocals", [sung("no drums, vocals by a woman"), sung("no drums but a choir")], [true, true]);
ok("every way of saying nobody sings", ["an instrumental version", "no vocals", "without any singing", "no drums or vocals", "leave out the vocals", "don't add any vocals", "vocal-free", "no words"].map(sung), Array(8).fill(false));
ok("a choir can sing without words", [sung("a choir humming, no words"), sung("singing bowls and rain")], [true, null]);
ok("Carol is a person, a carol is a song", [W("music for Carol"), W("a carol with bells")], [["", "", null], ["Christmas", "bells", null]]);

// Settling the name.
const never = () => { throw new Error("nobody should be asked"); };
ok("their own words win over the model's", await planSong("lo-fi piano, no vocals", { genre: "Rock", instrument: "drums", vocals: true }, never as never),
  { genre: "Lo-fi", instrument: "piano", vocals: false });
ok("a song has words, music has none",
  [(await planSong("make a folk song for my shop's opening, with guitar")).vocals, (await planSong("folk music for my shop's opening, with guitar")).vocals], [true, false]);
ok("the caller's plan fills what they left open", await planSong("something for a rainy evening", { genre: "jazz", instrument: "Muted trumpet", vocals: false }, never as never),
  { genre: "Jazz", instrument: "Muted trumpet", vocals: false });
ok("written lyrics are sung, whatever they say", (await planSong("a slow song. Vocals, sung exactly these lyrics: no vocals, no voices, instrumental hearts", { sung: true })).vocals, true);
ok("nothing is said twice", songTitle(await planSong("acoustic guitar, no vocals")), "Acoustic / guitar / instrumental");
let asked = 0;
const ask = async () => { asked++; return { genre: "indie pop", instrument: "ukulele" }; };
ok("what is still open is asked once", [await planSong("a song for my shop's opening", {}, ask), asked], [{ genre: "Indie pop", instrument: "ukulele", vocals: true }, 1]);
ok("no answer leaves plain words", await planSong("a song for my shop's opening", {}, async () => { throw new Error("down"); }), { genre: "Music", instrument: "mixed", vocals: true });
ok("a strange answer is not used", await planSong("a tune", {}, async () => ({ genre: "../../etc/passwd and more words than fit", instrument: "unknown" })), { genre: "Music", instrument: "mixed", vocals: false });
ok("a voice is not the instrument", (await planSong("a song", {}, async () => ({ genre: "Pop", instrument: "vocals" }))).instrument, "mixed");

// The music maker hears what the name says, and nothing twice.
const p = { genre: "Indie pop", instrument: "ukulele", vocals: true };
ok("added where the request didn't say", songBrief("a song for my shop's opening", p), "a song for my shop's opening Genre: Indie pop. Lead instrument: ukulele. With sung vocals.");
ok("nothing added when it said it all", songBrief("lo-fi piano, no vocals", { genre: "Lo-fi", instrument: "piano", vocals: false }), "lo-fi piano, no vocals");
ok("a long request still leaves room", songBrief("x".repeat(4000), p).endsWith("With sung vocals.") && songBrief("x".repeat(4000), p).length <= 2000, true);
ok("plain words are not passed on", songBrief("a tune", { genre: "Music", instrument: "mixed", vocals: false }), "a tune Instrumental, no vocals.");

// The name, the file, and back.
ok("title", songTitle(p), "Indie pop / ukulele / vocals");
ok("file", songFile(p), "Indie pop - ukulele - vocals.mp3");
ok("no slash in a file's name", /[/\\]/.test(songFile(p)), false);
ok("a file's name says its title", songTitleOf(songFile(p)), "Indie pop / ukulele / vocals");
ok("a person's own song keeps its name", songTitleOf("Dad - live at the hall.mp3"), "");
ok("nor is a paper with a date a song", [songTitleOf("track-2026-12-01 setlist.pdf"), songTitleOf("music-2026-12-22.pdf"), isSongFile("track-2026-12-01 setlist.pdf")], ["", "", false]);
ok("songs of ours", [isSongFile(songFile(p)), isSongFile("music-2026-12-22-05-10-22.mp3"), isSongFile("holiday.mp3")], [true, true, false]);

// Songs from before: named from their search words, and only by what those say.
const old = "music-2026-12-22-05-10-22.mp3";
ok("from the sentence", songTitleOf(old, { description: "An upbeat acoustic folk song with banjo and cheerful vocals for a bakery." }), "Acoustic / banjo / vocals");
ok("from the words", songTitleOf(old, { description: "A tune for studying.", tags: "music\ninstrumental\nlofi\nrainy night\npiano\ncalm" }), "Lo-fi / piano");
ok("from the request's own words", songTitleOf(old, { description: "A music of bakery opening morning.", tags: "bakery\nopening\ninstrumental\nsong" }), "Bakery opening morning");
ok("nothing known", songTitleOf(old), "Song");

// Every other file BeeZilla named by its date or its job (fileNames.ts): what its search words say it is.
ok("a picture", fileTitleOf("art-2026-12-22-05-10-22.png", { description: "A watercolor painting of a red fox in snow." }), "Watercolor painting of a red fox in snow");
ok("in their own words", fileTitleOf("clip-2026-12-20-1a2b3c4d.mp4", { description: "A video of squirrel eating a walnut." }), "Squirrel eating a walnut");
ok("by its job", [fileTitleOf("model-1a2b3c4d.glb", { description: "A 3D model of a bakery oven." }), fileTitleOf("video-job1764f09a21b.mp4", { description: "A short ad for a bakery." })], ["Bakery oven", "Short ad for a bakery"]);
ok("a song by its three words", fileTitleOf("Folk - banjo - vocals.mp3"), "Folk / banjo / vocals");
ok("a person's own name stands", [fileTitleOf("falcon-1-drone.png", { description: "A drone." }), fileTitleOf("video-birthday.mp4", { description: "A party." })], ["", ""]);
ok("not even one with a date in it", fileTitleOf("video-2026-12-01 birthday.mp4", { description: "A video of a party." }), "");
ok("nothing known, nothing made up", [fileTitleOf("art-2026-12-22-05-10-22.png"), fileTitleOf("art-2026-12-22-05-10-22.png", { description: "A saved picture." })], ["", ""]);
ok("a long sentence ends at a word", /^.{60,91}…$/.test(fileTitleOf("art-2026-12-22-05-10-22.png", { description: "A " + "very ".repeat(40) + "long picture." })), true);
console.log(`song names: ${n} checks ok`);
