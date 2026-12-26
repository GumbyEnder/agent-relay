# See how it works: every command shows its orchestration; pictures you can place and change; card colours; Show in folder

**Date:** 2026-12-08 · **Status:** decided (where the box sits, in point 1, is superseded by
[The bounding box](the-bounding-box.md), 2026-12-23)

**Owner's words:** "Make it so that whenever you use Bzilla, that is under agent relay, what happens
when you give it any command is it shows the orchestration behind that command in real time in a
small box. Make it so that you have to zoom in quite a bit to understand and cover it. And we'll say
detailed technical orchestration. So let's say I just ask it, what's the weather like, right? And its
sequence is to load the agent.md, figure out the context, discover the user's location through their
IP or through the history, and then figure out from there how to use the browser, and then to log
into like the weather network and check the weather, and then to produce a text report. All of those
are different steps, and the output would be sent to the user. And then you would have a line that
would go to the conversation, and then it would say, this is the output. You would also see the
inference flowing in and which model it is. Like, okay, cloud provider or local provider, or it would
show what it's providing. And that would be like a blue striped line that flows in an animated way.
So you could see, okay, this is the inference. And when you hover over it, it would say Grok 4.7 or
something, you know. It would give you an idea. The idea is to teach people how what happens in the
background works, so that people understand it, fundamentally speaking. And by the way, the thing
that shows up at the start should be chat, not conversation, but chat. That's the fundamental tenet
of everything in this. Let's talk about images as well. You need to be able to have an image section.
Fundamentally, how it works is that when you click it, it gives you something under your mouse where
you can click anywhere on the space to lay down an image. I'm going to ask you, would you like to
upload, or would you like to generate via text or draw in order to generate? If you upload, in the top
right corner, it'll give you an edit button. That's clear and highlighted whenever you are hovering
over the image. When you click on edit, it'll give you a text field to edit the image. Along with a
model selector allowing you to choose what sort of edit you want, the proportions you want, 1:1,
16:9, whatever, you know. And then you can just type how you want to modify the image. When you type
type something in, and command it to change something, then the line around the box, so let's say we
have a yellow line that goes around the box, that one begins to circle to show that it's loading
something. That way you know, oh, something is about to load. It goes around in circles around the
actual thing. So that you can kind of say it's loading as it's going around the thing. You should be
able to change the card color on each card. If you want to. This is not just a black on black sort of
thing. Whenever it creates something locally on the local version of this, you should be able to
right click it and show in a folder. So like if it's created an image, it should be able to show you
that in a folder. Regardless, everything in memory as well is going to be on a folder in your
computer. So you should be able to click anything, including chat history, and see the actual thing
in your folder in your computer if you want to."

**Decisions:**

1. **One small "How it works" box beside the Chat card, per chat.** Every command (typed or spoken)
   draws its orchestration there live, as it happens: the steps the turn really took, in order, each
   with what it read or did, and every model call. The box is small on purpose and the words in it
   are tiny: it reads as a picture of the work at normal size, and the board now zooms in to 8x
   (it stopped at 3x), where every step's details can be read. The box keeps the last 12 commands;
   ‹ › steps back through them. One box rather than one per command, so a long chat does not bury
   the board in boxes.
2. **Only what really happened is drawn.** The server records each step from inside the turn
   (`src/lib/buzzy/boardTrace.ts`); nothing is a made-up sequence. A step that did not happen (the
   browser on a turn that did not need it) is not drawn. BeeZilla does not look up where someone is
   from their internet address: the box shows where the turn's sense of place really came from (the
   browser's time zone, a remembered fact, the board), and no new location lookup was added.
3. **Inference is a blue striped line that flows** from the model to the step that used it, moving
   while the model is answering and still once it has. Pointing at the line (or the model) says the
   model, who served it, whether it ran in the cloud or on this computer, how long it took and how
   many tokens went in and out. Every model call in a turn is caught where it is made (llm.ts, the
   voice lane, the picture maker, BeeZilla's look at pictures), so none is missed.
4. **The first thing is "Chat", not "Conversation".** The card the conversation sits in is the
   Chat card; the box starts at "Chat" (your message comes in) and ends with a line back to the Chat
   card that says "This is the output".
5. **Image (I) on the board's tools.** Picking it carries a picture frame under the pointer; a click
   lays it down. The empty frame asks: Upload, Make it from words, or Draw it. A picture's Edit
   button sits in its top-right corner and lights up while the pointer is over the picture. Edit
   opens: what to change (words), the picture model (each says what it is good at), and the
   proportions (Keep, 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 21:9). While the picture maker works, a
   bright line runs round and round the card's edge in the board's accent colour.
6. **Proportions are kept, not hoped for.** The ratio goes to the picture model (`image_config`), and
   a picture that comes back in another shape is trimmed to the asked shape from its centre, because
   some models ignore the ratio (Google's forum reports Gemini doing so).
7. **Every card can have its own colour** (its ⋯ → Colour; a right-click until 2026-12-25): ten colours and Default. The card
   is tinted, its edge takes the colour, and words stay readable.
8. **Show in folder, in the BeeZilla app on this computer.** Everything BeeZilla keeps there is also
   a real file in one folder (`Documents/BeeZilla`, laid out like the Memory tree: knowledge, systems,
   assets): memories, chats (as readable text), pictures and files, agents' agent.md, recipes.
   Press ⋯ on a picture, file or chat on the board, or press Show in folder on anything in Memory or
   History, and the computer's own file window opens with that file picked. The website has no
   folder on your computer, so the choice only appears in the app.
