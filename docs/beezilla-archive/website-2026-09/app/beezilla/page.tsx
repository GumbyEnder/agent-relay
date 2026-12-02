import type { Metadata } from 'next';
import { BeeZillaWebsite } from '@/components/beezilla/website';

export const metadata: Metadata = {
  title: 'BeeZilla — From confusion to clarity.',
  description: 'Just talk it through. BeeZilla organizes the work, builds the team, and turns each task into cards you can follow.',
  alternates: { canonical: '/beezilla' },
  openGraph: { title: 'BeeZilla', description: 'Speak to BeeZilla. He does the rest.', images: [] },
  twitter: { card: 'summary', title: 'BeeZilla', description: 'Speak to BeeZilla. He does the rest.', images: [] },
};

export default function Page() { return <BeeZillaWebsite />; }
