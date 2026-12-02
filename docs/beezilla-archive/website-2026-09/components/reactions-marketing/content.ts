export const REACTIONS = [
  { text: "I'm speechless.", emphasis: 'speechless.' },
  { text: "I'm on board with this project, like full throttle", emphasis: 'full throttle' },
  { text: 'This is freaking awesome.', emphasis: 'awesome.' },
  { text: 'I can actually get paid for my work.', emphasis: 'get paid' },
  { text: 'I gotta slow my brain down.', emphasis: 'slow my brain down.' },
  { text: "it's like you were listening to my conversation", emphasis: 'listening to my conversation' },
] as const;

export const TREATMENTS = [
  { name: 'Open the doors', intro: 'Each time I share this idea…', sub: 'These are the kinds of responses I get.', order: [0,1,2,3,4,5] },
  { name: 'Speechless', intro: 'Sometimes, the reaction says it all.', sub: 'The first responses to the idea.', order: [0,2,1,4,3,5] },
  { name: 'The split', intro: 'The idea lands.', sub: 'Then the questions start.', order: [5,0,4,1,2,3] },
  { name: 'From wow to yes', intro: 'First, the reaction. Then, the yes.', sub: 'From surprise to wanting in.', order: [2,0,4,1,3,5] },
  { name: 'The signal', intro: 'This is what I keep hearing.', sub: 'The short version.', order: [0,1,3,2,5,4] },
  { name: 'In their words', intro: 'The best part? The response.', sub: 'In their own words.', order: [5,4,0,2,1,3] },
  { name: 'Full volume', intro: 'Some ideas get a reaction.', sub: 'The first responses to the idea.', order: [2,4,0,3,1,5] },
  { name: 'The invitation', intro: 'They don’t just get it.', sub: 'They want in.', order: [1,3,0,2,5,4] },
  { name: 'The double take', intro: 'You can hear the double take.', sub: 'The first responses to the idea.', order: [5,0,2,4,1,3] },
  { name: 'One after another', intro: 'The conversation keeps going.', sub: 'And the reactions keep coming.', order: [0,2,4,5,1,3] },
  { name: 'Room to react', intro: 'I explain the idea.', sub: 'Then I get this.', order: [4,0,2,5,1,3] },
  { name: 'The next step', intro: 'From understanding to wanting in.', sub: 'An early signal worth listening to.', order: [0,5,2,4,3,1] },
] as const;

const EARLIER_ROUNDS = [
  {
    "name": "Cozy driving without cars",
    "headline": "Best cozy driving game prompt (without cars) gets made.",
    "special": "Make the journey feel cozy without using a car.",
    "rules": [
      "No cars or combat",
      "Browser playable",
      "The vehicle changes how you explore"
    ],
    "prompt": "Drive a tiny houseboat through a lantern-lit canal town. Radio stations change the weather and open new waterways. Make it calm, curious and playable in a browser."
  },
  {
    "name": "Space-rainbow FPS without guns",
    "headline": "Best space-rainbow FPS prompt without guns gets made.",
    "special": "A first-person space game where rainbows replace weapons.",
    "rules": [
      "No guns or violence",
      "First-person movement",
      "Colors must change the world"
    ],
    "prompt": "Explore drifting planets in first person. Cast rainbows from your hands to grow bridges, redirect light and find a route home. Nothing gets shot or destroyed."
  },
  {
    "name": "Luxury website for a Mars colony",
    "headline": "Best luxury Mars colony website prompt gets made.",
    "special": "Make a colony on Mars feel like a place people want to visit.",
    "rules": [
      "A premium travel website",
      "Show habitats and experiences",
      "Include a working itinerary planner"
    ],
    "prompt": "Create a luxury travel website for a Mars colony, with glass habitats, guided crater walks and a trip planner. Balance otherworldly views with clear information about what a guest can book."
  },
  {
    "name": "A city without buildings",
    "headline": "Best city without buildings game prompt gets made.",
    "special": "Build a recognizable city without constructing a single building.",
    "rules": [
      "No buildings",
      "Three resources maximum",
      "People must respond to your choices"
    ],
    "prompt": "Grow a city made of migrating people. Paths become traditions, and changing one route changes how the community shares food, music and knowledge."
  },
  {
    "name": "Neighborhood skill-swap app",
    "headline": "Best neighborhood skill-swap app prompt gets made.",
    "special": "Help neighbors exchange what they know.",
    "rules": [
      "Trade skills rather than money",
      "Show a useful match",
      "Make availability easy to understand"
    ],
    "prompt": "Build a neighborhood app that matches a guitar lesson with bicycle repair. Show what each neighbor can offer, what they need and when they can meet."
  },
  {
    "name": "Personal learning dashboard",
    "headline": "Best learning dashboard prompt gets made.",
    "special": "Make a difficult subject easier to learn and revisit.",
    "rules": [
      "One learning goal",
      "Visible progress",
      "A useful daily activity"
    ],
    "prompt": "Create a learning dashboard for someone studying astronomy. Turn a large goal into small visual lessons, show what they remember and suggest one useful activity each day."
  },
  {
    "name": "Zero-waste café website",
    "headline": "Best zero-waste café website prompt gets made.",
    "special": "Show how yesterday’s ingredients inspire today’s menu.",
    "rules": [
      "A changing menu",
      "Clear ingredient information",
      "A working meal builder"
    ],
    "prompt": "Make a café website where surplus ingredients become a daily menu. Let visitors build a meal, see its ingredients and understand how the kitchen avoids waste."
  },
  {
    "name": "Family day planner",
    "headline": "Best family day planner prompt gets made.",
    "special": "Plan a good day around real constraints.",
    "rules": [
      "Budget and travel time matter",
      "Include an indoor alternative",
      "No account needed to try it"
    ],
    "prompt": "Build a family day planner that combines a budget, children’s interests and travel time. Suggest a clear itinerary and offer an indoor version if the weather changes."
  },
  {
    "name": "Interactive museum exhibit",
    "headline": "Best interactive museum exhibit prompt gets made.",
    "special": "Let a visitor explore an idea instead of reading a wall of text.",
    "rules": [
      "One scientific idea",
      "A hands-on interaction",
      "Clear labels for every control"
    ],
    "prompt": "Create an interactive museum exhibit about sound. Let visitors change a string’s length and tension, hear the result and see why its pitch changes."
  },
  {
    "name": "Accessible music tool",
    "headline": "Best accessible music tool prompt gets made.",
    "special": "Let someone make music without reading sheet music.",
    "rules": [
      "Keyboard accessible",
      "Visual feedback for sound",
      "Save a short composition"
    ],
    "prompt": "Build a music tool where colored shapes become notes. Make every control work with a keyboard, show rhythm visually and let people save and replay a short composition."
  },
  {
    "name": "Local volunteering portal",
    "headline": "Best local volunteering portal prompt gets made.",
    "special": "Help someone find a useful way to spend two spare hours.",
    "rules": [
      "Filter by time and location",
      "Explain the task clearly",
      "Show what help is still needed"
    ],
    "prompt": "Create a volunteering portal that matches two spare hours with nearby tasks. Show the time, place and practical impact of each opportunity without making someone fill out a long profile."
  },
  {
    "name": "A feature for the previous winner",
    "headline": "Best new feature prompt for the previous winner gets made.",
    "special": "Improve a real build people have already tried.",
    "rules": [
      "Start with the last winning build",
      "Add one useful feature",
      "Preserve what already works"
    ],
    "prompt": "Add a shared itinerary to the family day planner so everyone can suggest one stop. Keep the budget visible and show how each suggestion changes the day."
  }
] as const;

// Current themes first. Older useful themes remain available; rejected city idea is removed.
export const ROUNDS = [{
 name:'A video game about cows',headline:'Best cow game prompt gets made.',
 special:'We start with a cow. You decide what happens next.',
 rules:['Keep the same world','Add one surprising twist','Make it playable in a browser'],
 prompt:'Add UFOs that steal cows'
},EARLIER_ROUNDS[2],{
 name:'Explain science in 3D',headline:'Explain a scientific idea with an interactive 3D website.',
 special:'Make something difficult easy to see.',
 rules:['Explain one scientific idea','Let people explore it','Keep the explanation accurate'],
 prompt:'Show how a prism splits white light into colors.'
},EARLIER_ROUNDS[0],EARLIER_ROUNDS[1],...EARLIER_ROUNDS.slice(4)] as const;

export const MARKETING_LAYOUTS = [
  {id:'original-1',name:'Original 01 · white opening'},
  {id:'original-2',name:'Original 02 · orange opening'},
  {id:'original-3',name:'Original 03 · dark left opening'},
  {id:'original-4',name:'Original 04 · reversed columns'},
  {id:'original-5',name:'Original 05 · two-column process'},
  {id:'original-6',name:'Original 06 · orange opening'},
  {id:'original-7',name:'Original 07 · dark left opening'},
  {id:'original-8',name:'Original 08 · reversed columns'},
  {id:'original-9',name:'Original 09 · two-column process'},
  {id:'original-10',name:'Original 10 · orange opening'},
  {id:'original-11',name:'Original 11 · dark left opening'},
  {id:'original-12',name:'Original 12 · reversed columns + pairs'},
  {id:'current',name:'Later · single-line community opening'},
] as const;
export function readLayout(value:string|null){return MARKETING_LAYOUTS.find(x=>x.id===value)?.id??'original-1';}
export function readOption(value: string | null,count=12) {
  const n=Number(value); return Number.isInteger(n)&&n>=1&&n<=count?n-1:0;
}


const EVOLUTION_ARCHIVE = [
  {
    id:'cow',name:'Selected · cows fight back',title:'The top-voted comment',emphasis:'becomes the twist.',
    subtitle:'Start with a game theme. Watch what people add.',
    captions:['Start with a game theme.','Reddit builds the weirdness.','The game evolves as people vote.'],
    alts:['A cow in the daytime farm game.','A UFO steals the cow under a night sky.','The cow fights back against the UFO in the same game.'],
    images:['/brand/marketing-revision-7/cow-reference.webp','/brand/marketing-revision-7/cow-reference.webp','/brand/marketing-revision-7/cow-reference.webp'],
  },
  {
    id:'island-reference',name:'Island → village → turtle',title:'One prompt',emphasis:'changes everything.',
    subtitle:'Each winning comment changes what the world can become.',
    captions:['Start with an island.','Build a village.','Reveal it is a turtle.'],
    alts:['A small island in a pixel-art sea.','The same island becomes a village.','The island is revealed as a giant turtle.'],
    images:['/brand/marketing-revision-7/island-reference.webp','/brand/marketing-revision-7/island-reference.webp','/brand/marketing-revision-7/island-reference.webp'],
  },
  {
    id:'cow-earlier', name:'Earlier cow → UFOs → cows fight back',
    title:'Reddit builds the', emphasis:'weirdness.',
    subtitle:'One winning prompt at a time, the same world turns into something nobody expected.',
    captions:['Start with a cow.','Add UFOs.','Let the cows fight back.'],
    alts:['The first version starts with a cow.','The cow’s world now includes UFOs.','The cows fight back against the UFOs.'],
    images:['/brand/marketing-sequences/cow-01.png','/brand/marketing-sequences/cow-02.png','/brand/marketing-sequences/cow-03.png'],
  },
  {
    id:'island', name:'Dock → island village → turtle',
    title:'Zoom out,', emphasis:'one prompt at a time.',
    subtitle:'The same place gets smaller as each prompt reveals more of the world.',
    captions:['Start at the dock.','Reveal the island village.','It was a turtle all along.'],
    alts:['A close view of the dock.','A wider view reveals the island village around the same dock.','The widest view reveals that the island is on a turtle.'],
    images:['/brand/marketing-sequences/island-01.png','/brand/marketing-sequences/island-02.png','/brand/marketing-sequences/island-03.png'],
  },
  {
    id:'original', name:'Earlier · character → tree → goat',
    title:'Each prompt adds', emphasis:'a new feature.',
    subtitle:'People come to see a prompt made. They watch the story evolve, prompt by prompt.',
    captions:['Start with a character.','Add a tree.','Add a goat.'],
    alts:['A blocky person in a simple two-dimensional world.','The same person and world, now with a tree.','The same person, world and tree, now with a goat.'],
    images:['/brand/marketing-refinement/evolution.png','/brand/marketing-refinement/evolution.png','/brand/marketing-refinement/evolution.png'],
  },
] as const;
export const EVOLUTION_OPTIONS = EVOLUTION_ARCHIVE.filter(item=>item.id==='cow'||item.id==='original');
export const ZOOM_OPTIONS = [EVOLUTION_ARCHIVE.find(item=>item.id==='island')!,EVOLUTION_ARCHIVE.find(item=>item.id==='island-reference')!];
export const SCIENCE_OPTIONS = [
 {id:'eclipse',name:'Eclipse · Earth and Moon',title:'Best scientific visualization',emphasis:'prompt gets made.',subtitle:'Explain an eclipse in 3D.',captions:['Start with Earth and the Moon.','Show how the shadow forms.','Follow it across the Earth.'],images:[1,2,3].map(n=>`/brand/revision-8/science-0${n}.webp`),alts:['Cinematic Earth and Moon in space.','An illustrative view of the Moon casting a shadow onto the Earth.','A closer view follows the eclipse shadow over the Earth.']},
 {id:'prism',name:'Earlier · light and prisms',title:'Best scientific visualization',emphasis:'prompt gets made.',subtitle:'Explain how a prism turns white light into a rainbow.',captions:['Start with a scientific idea.','Show what happens inside.','Let the next prompt go further.'],images:[1,2,3].map(n=>`/brand/marketing-revision-7/science-0${n}.webp`),alts:['A glass prism and a light source.','The prism splits white light into a spectrum.','A second prism recombines the colors.']}
] as const;
export type EvolutionOption=typeof EVOLUTION_OPTIONS[number]['id'];
export function readEvolution(value:string|null):EvolutionOption{return EVOLUTION_OPTIONS.find(item=>item.id===value)?.id??'cow';}
