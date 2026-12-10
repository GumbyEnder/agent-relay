import {
  BadgeCheck,
  Blocks,
  Bot,
  FileSearch,
  ListChecks,
  MessageSquare,
  Network,
  Radio,
  ScanSearch,
  ShieldCheck,
  Users,
  Waypoints,
} from 'lucide-react';

export type IterationNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const iterations = [
  { number: 1, title: 'Signal Filter', code: 'SIG' },
  { number: 2, title: 'Hex Archive', code: 'HEX' },
  { number: 3, title: 'Searchlight', code: 'LUX' },
  { number: 4, title: 'Long Proof', code: 'PRF' },
  { number: 5, title: 'Dead Reckoning', code: 'MAP' },
  { number: 6, title: 'Core Sample', code: 'CORE' },
  { number: 7, title: 'Opening Night', code: 'CUE' },
] as const;

export const screeningStages = [
  { label: 'Language pass', detail: 'Sound · spelling · recall' },
  { label: 'Domain research', detail: 'Patterns and collisions checked' },
  { label: 'Mark screening', detail: 'Possible conflicts surfaced' },
  { label: 'Memory test', detail: 'Distinct after one hearing' },
  { label: 'Character fit', detail: 'A name the identity could own' },
] as const;

export const rejectionNotes = [
  'Too generic',
  'Hard to say',
  'Weak recall',
  'Crowded territory',
  'Wrong tone',
  'No visual spark',
  'Keep searching',
] as const;

export const visualStudies = [
  { src: '/brand/journey/a01.webp', label: 'Proportion study' },
  { src: '/brand/journey/a06.webp', label: 'Shell direction' },
  { src: '/brand/journey/b01.webp', label: 'Silhouette route' },
  { src: '/brand/journey/b07.webp', label: 'Motion language' },
  { src: '/brand/journey/a09.webp', label: 'Gesture system' },
  { src: '/brand/journey/b10.webp', label: 'Face exploration' },
  { src: '/brand/journey/b15.webp', label: 'Material route' },
] as const;

export const expressions = [
  { label: 'Delighted', x: 1, y: 0 },
  { label: 'Thinking', x: 0, y: 1 },
  { label: 'Loading', x: 3, y: 1 },
  { label: 'Idea', x: 5, y: 1 },
  { label: 'Focused', x: 0, y: 2 },
  { label: 'Skeptical', x: 5, y: 2 },
  { label: 'On it', x: 4, y: 1 },
] as const;

export const problems = [
  'Technically complex setup',
  'Nothing moves until you teach it how',
  'Little clarity behind the scenes',
] as const;

export const benefits = [
  {
    title: 'Speak naturally',
    short: 'Accessible',
    copy: 'Talk it through live. Assumptions get challenged and the right outcome gets clear before effort is spent.',
    icon: MessageSquare,
  },
  {
    title: 'Let the right team form',
    short: 'Non-technical',
    copy: 'The orchestrator gathers the skills, agents, and proven workflows the work actually needs.',
    icon: Users,
  },
  {
    title: 'See and verify the work',
    short: 'Followable',
    copy: 'Every step becomes a visible task with a clear state, a clear handoff, and an outcome you can confirm.',
    icon: ListChecks,
  },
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

export const lanes = [
  { name: 'Inbox', color: '#a1a1aa' },
  { name: 'Ready', color: '#5b8def' },
  { name: 'Running', color: '#ffc400' },
  { name: 'Needs human', color: '#e8a54b' },
  { name: 'Review', color: '#8b9cb3' },
  { name: 'Done', color: '#6b7280' },
] as const;

export const boardCards = [
  { lane: 0, title: 'Clarify the launch outcome', meta: 'Voice brief' },
  { lane: 1, title: 'Collect the source context', meta: 'Context ready' },
  { lane: 2, title: 'Build the release candidate', meta: 'Agent team · live' },
  { lane: 3, title: 'Choose the final message', meta: 'Your judgment' },
  { lane: 4, title: 'Check every requirement', meta: 'Verification' },
  { lane: 5, title: 'Confirm the real outcome', meta: 'Complete' },
] as const;

export const specialists = [
  { label: 'Research', icon: FileSearch },
  { label: 'Plan', icon: Waypoints },
  { label: 'Build', icon: Blocks },
  { label: 'Review', icon: ScanSearch },
  { label: 'Verify', icon: ShieldCheck },
  { label: 'Deliver', icon: BadgeCheck },
] as const;

export const workflow = [
  {
    title: 'Talk through the outcome',
    copy: 'A voice conversation tests the idea and makes success concrete before anything is built.',
    icon: MessageSquare,
  },
  {
    title: 'Gather the whole context',
    copy: 'The information, constraints, and connected sources the work depends on are organized in one place.',
    icon: FileSearch,
  },
  {
    title: 'Draft the right team',
    copy: 'Specialist agents and proven skills are selected from the Hive for this specific mission.',
    icon: Users,
  },
  {
    title: 'Turn the plan into cards',
    copy: 'The project becomes an ordered board of concrete tasks, owners, dependencies, and visible states.',
    icon: ListChecks,
  },
  {
    title: 'Use your subscriptions',
    copy: 'The technical work runs through the capable tools and subscriptions you already have.',
    icon: Bot,
  },
  {
    title: 'Watch every handoff',
    copy: 'Progress, calls, outputs, and exceptions stay visible while the orchestrator keeps work moving.',
    icon: Radio,
  },
  {
    title: 'Verify the real result',
    copy: 'The finished work is checked against the original objective, then returned to you for confirmation.',
    icon: BadgeCheck,
  },
  {
    title: 'Strengthen the Hive',
    copy: 'What worked can become a reusable workflow without exposing anything about your private project.',
    icon: Network,
  },
] as const;
