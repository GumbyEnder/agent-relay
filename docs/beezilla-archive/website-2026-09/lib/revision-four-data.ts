import {
  BadgeCheck,
  Blocks,
  FileSearch,
  ListChecks,
  MessageSquare,
  SearchCheck,
  Users,
} from 'lucide-react';

export type JourneyDirection = 'a' | 'b' | 'c';
export type SiteDirection = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const journeyDirections = [
  { id: 'a', title: 'Convergence', short: 'Impact + readable scale' },
  { id: 'b', title: 'Hex Archive', short: 'Evidence, one record at a time' },
  { id: 'c', title: 'Darkroom Proof', short: 'Full-frame, dark-to-light reveal' },
] as const;

export const siteDirections = [
  { number: 1, title: 'Signal Divide', code: 'DIVIDE' },
  { number: 2, title: 'Control Deck', code: 'CONTROL' },
  { number: 3, title: 'Hive Core', code: 'CORE' },
  { number: 4, title: 'Guided Mission', code: 'PATH' },
  { number: 5, title: 'Human Seat', code: 'HUMAN' },
  { number: 6, title: 'Hex Atlas', code: 'ATLAS' },
  { number: 7, title: 'Daybreak', code: 'DAY' },
] as const;

export const namingTruths = [
  {
    marker: '01',
    title: 'I wanted something anthropomorphic.',
    body: 'A name that already felt like a character.',
  },
  {
    marker: '02',
    title: 'Everything anthropomorphic was taken.',
    body: 'The obvious names already belonged to someone else.',
  },
  {
    marker: '03',
    title: 'Available domains often cost around $10,000.',
    body: 'A usable name still had to be practical to own.',
  },
  {
    marker: '04',
    title: 'Preliminary trademark searches rejected more.',
    body: 'Crowded territory made strong options unusable.',
  },
  {
    marker: '05',
    title: 'It had to be easy to remember.',
    body: 'Thousands of names. One name.',
  },
] as const;

export const oldWayProblems = [
  'Technically complex setup',
  "Can't do anything you don't teach it",
  'Little clarity behind the scenes',
] as const;

export const journeyBoards = [
  { src: '/brand/journey-full/a02.webp', label: 'Proportion' },
  { src: '/brand/journey-full/a03.webp', label: 'Hands' },
  { src: '/brand/journey-full/a06.webp', label: 'Construction' },
  { src: '/brand/journey-full/a08.webp', label: 'Movement' },
  { src: '/brand/journey-full/a09.webp', label: 'Gestures' },
  { src: '/brand/journey-full/a11.webp', label: 'Materials' },
  { src: '/brand/journey-full/a12.webp', label: 'Expressions' },
  { src: '/brand/journey-full/b02.webp', label: 'Faces' },
  { src: '/brand/journey-full/b04.webp', label: 'Hands' },
  { src: '/brand/journey-full/b06.webp', label: 'Colour' },
  { src: '/brand/journey-full/b09.webp', label: 'Movement' },
  { src: '/brand/journey-full/b14.webp', label: 'Materials' },
] as const;

export const expressionFrames = [
  { label: 'Delighted', x: 1, y: 0 },
  { label: 'Thinking', x: 0, y: 1 },
  { label: 'Surprised', x: 3, y: 1 },
  { label: 'Idea', x: 5, y: 1 },
  { label: 'Focused', x: 0, y: 2 },
  { label: 'Skeptical', x: 5, y: 2 },
  { label: 'On it', x: 4, y: 1 },
] as const;

export const benefits = [
  {
    title: 'Accessible.',
    line: "Voice chat with BeeZilla and he'll work out what you need, live.",
    detail:
      'He can push back, grill the idea, and test assumptions before effort is wasted.',
    icon: MessageSquare,
  },
  {
    title: 'Non-technical.',
    line: 'He pulls in the right skills, agents, and orchestrations to get the job done.',
    detail:
      'He can borrow proven workflows and assemble a team from the Hive without making you hunt through agent files.',
    icon: Users,
  },
  {
    title: 'Followable.',
    line: 'He breaks each step into tasks you can see.',
    detail:
      'No need to hunt for skills or agent files. The UI gives you easy access to it all.',
    icon: ListChecks,
  },
] as const;

export const specialists = [
  { label: 'Research', icon: FileSearch },
  { label: 'Build', icon: Blocks },
  { label: 'Review', icon: SearchCheck },
  { label: 'Verify', icon: BadgeCheck },
] as const;

export const boardLanes = [
  { title: 'To do', color: '#8f99a7', example: 'Clarify the goal' },
  { title: 'Ready', color: '#377dff', example: 'Gather the right context' },
  { title: 'Working', color: '#ffc400', example: 'Build the website' },
  { title: 'Needs you', color: '#ff8a34', example: 'Confirm the direction' },
  { title: 'Review', color: '#9a63df', example: 'Check every route' },
  { title: 'Done', color: '#2bb673', example: 'Verify the release' },
] as const;

export const workflow = [
  'BeeZilla is a smart voice agent who helps make sure you are building the right thing before you build it.',
  'He organizes your idea and pulls in outside information so he has the full context.',
  'He breaks each project into tasks on a Kanban board.',
  'He drafts a dedicated team of agents with the right skills from the Hive.',
  'He uses the subscriptions you already have to do the work.',
  'He checks that the work was done correctly.',
  'You verify that it worked; what worked can be shared with the Hive without sharing anything about your project.',
] as const;

export const professions = [
  'doctor',
  'lawyer',
  'founder',
  'designer',
  'researcher',
  'teacher',
  'builder',
  'creator',
] as const;
