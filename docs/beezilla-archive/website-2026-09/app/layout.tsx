import type { Metadata } from 'next';
import { Geist, Geist_Mono, Oxanium } from 'next/font/google';
import './globals.css';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

const oxanium = Oxanium({
  variable: '--font-oxanium',
  subsets: ['latin'],
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL || 'http://localhost:3000'),
  title: 'The Journey',
  description:
    'The naming and character journey, with the destination revealed only at the end.',
  icons: {
    icon: '/favicon.svg',
  },
  alternates: {
    canonical: '/',
  },
  openGraph: {
    title: 'The Journey',
    description: 'The naming and character journey, with the answer held until the end.',
    images: [{ url: '/og.svg', width: 1200, height: 630, alt: 'The Journey' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'The Journey',
    description: 'The naming and character journey, with the answer held until the end.',
    images: ['/og.svg'],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} ${oxanium.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
