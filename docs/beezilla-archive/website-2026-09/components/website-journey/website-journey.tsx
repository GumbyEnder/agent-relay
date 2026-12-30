'use client';

import {isCurrentHiveRevision} from '../board-variations/selection';

import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import Image from 'next/image';
import { ArrowRight } from 'lucide-react';
import { BoardVariations } from '../board-variations/board-variations';
import assets from './assets.json';
import styles from './website-journey.module.css';

type Art = {
  src: string;
  title: string;
  width: number;
  height: number;
  id: string;
};
type Board = (typeof assets.boards)[number];
type Vars = CSSProperties & Record<`--${string}`, string | number>;
const names = [
  'The wall',
  'The filmstrip',
  'The proof',
  'The scale',
  'The shutters',
  'The cutting room',
  'The shortlist',
];
const b = assets.boards;
const primary = [b[0], b[1], b[3], b[5], b[6]];

function ArtImage({ art, eager = false }: { art: Art; eager?: boolean }) {
  return (
    <Image
      unoptimized
      src={art.src}
      alt={art.title}
      width={art.width}
      height={art.height}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
    />
  );
}

// Retain original pixels outside the two corrected content bands.
function OrderedSecondFold({art}:{art:Art}) {
  const [reordered,setReordered]=useState(false);
  const clipId=useId().replace(/:/g,'');
  useEffect(()=>{const update=()=>setReordered(isCurrentHiveRevision(new URLSearchParams(location.search).get('hiveRevision')));update();addEventListener('popstate',update);return()=>removeEventListener('popstate',update);},[]);
  return <div style={{position:'relative'}} data-second-fold-reordered={reordered||undefined}>
    <ArtImage art={reordered?{...art,title:'Speak to BeeZilla. He does the rest. 1 Just talk it through. 2 He gathers the context. 3 He builds the team. 4 He plans the work. 5 He checks their results.'}:art} eager/>
    {reordered&&<svg viewBox="0 0 1672 941" aria-hidden="true" data-second-fold-overlay data-second-fold-roomy style={{position:'absolute',inset:0,width:'100%',height:'100%',pointerEvents:'none'}}>
      <defs>
        <clipPath id={`${clipId}-bands`}><rect x="0" y="413" width="1672" height="331"/></clipPath>
        <clipPath id={`${clipId}-board`}><rect x="597" y="579" width="522" height="160" rx="9"/></clipPath>
        <clipPath id={`${clipId}-antennae`}><rect x="1190" y="725" width="150" height="19"/></clipPath>
      </defs>
      <g clipPath={`url(#${clipId}-bands)`}>
        <image href="/brand/revision-5-feedback/2-taller.png" width="1671" height="941"/>
        <rect x="582" y="575" width="564" height="169" fill="#000"/>
      </g>
      {/* Translate the original Kanban without resizing either axis. */}
      <g clipPath={`url(#${clipId}-board)`} data-original-kanban>
        <image href={art.src} width="1672" height="941" transform="translate(0 150)"/>
      </g>
      <image href={art.src} width="1672" height="941" clipPath={`url(#${clipId}-antennae)`}/>
    </svg>}
  </div>;
}

function Traces() {
  return (
    <svg
      className={styles.traces}
      viewBox="0 0 1440 900"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <g fill="none" stroke="currentColor" strokeWidth="1">
        <path d="M0 125h125l55 55h145m-325-38h114l60 60h87M1440 683h-123l-72-72h-145m340 88h-135l-71-71h-63M65 0v49l42 42h135M1375 900v-49l-42-42h-135" />
        <path
          d="M40 390v-90l35-20 35 20v40l-35 20-35-20m0-40-35-20v-40l35-20 35 20v40M1400 360v90l-35 20-35-20v-40l35-20 35 20m0 40 35 20v40l-35 20-35-20v-40"
          opacity=".5"
        />
        <circle cx="325" cy="180" r="3" />
        <circle cx="261" cy="202" r="3" />
        <circle cx="1100" cy="611" r="3" />
        <circle cx="1171" cy="628" r="3" />
      </g>
      <g fill="currentColor">
        <path d="M8 88h25l15 15H23zm33 0h7l15 15h-7zm15 0h25l15 15H71zM1344 782h25l15 15h-25zm33 0h7l15 15h-7zm15 0h25l15 15h-25z" />
      </g>
    </svg>
  );
}

function Motion({
  children,
  className = '',
  height = 240,
}: {
  children: ReactNode;
  className?: string;
  height?: number;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const p = Math.max(
        0,
        Math.min(1, -rect.top / Math.max(1, rect.height - innerHeight)),
      );
      node.style.setProperty('--p', p.toFixed(5));
      const filmStep = p * 4;
      node.style.setProperty(
        '--film-index',
        String(
          Math.floor(filmStep) +
            Math.max(0, Math.min(1, ((filmStep % 1) - 0.68) / 0.32)),
        ),
      );
      node.style.setProperty(
        '--open',
        Math.max(0, Math.min(1, (p - 0.12) / 0.48)).toFixed(5),
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    schedule();
    addEventListener('scroll', schedule, { passive: true });
    addEventListener('resize', schedule);
    return () => {
      removeEventListener('scroll', schedule);
      removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <section
      ref={ref}
      className={`${styles.motion} ${className}`}
      style={{ '--duration': height, '--p': 0, '--open': 0 } as Vars}
      data-motion
    >
      <div className={styles.pin}>{children}</div>
    </section>
  );
}

function Number({ small = false }: { small?: boolean }) {
  return (
    <div className={small ? styles.smallNumber : styles.number}>
      <strong>1,500</strong>
      <span>images.</span>
    </div>
  );
}

function Intro({ variant }: { variant: number }) {
  return (
    <section className={styles.intro} data-intro>
      <Traces />
      <div className={styles.introBackdrop} aria-hidden="true">
        {[1, 2].map((n) => (
          <Image
            unoptimized
            key={n}
            src={`/brand/website-journey/overview-${n}.webp`}
            alt=""
            width="1926"
            height="836"
          />
        ))}
      </div>
      <div className={styles.introCopy}>
        <p className={styles.eyebrow}>The journey / Part two</p>
        <h2>
          Then came
          <br />
          the website.
        </h2>
        <p className={styles.introLine}>
          I had a name. I had a character.
          <br />
          Making the website was another story.
        </p>
        <a className={styles.button} href="#the-attempts">
          See what it took <ArrowRight size={17} />
        </a>
      </div>
      <div className={styles.introCount}>
        <Number small />
        <span>Many attempts. One direction.</span>
      </div>
      <div className={styles.cornerNote}>
        {variant === 0 ? 'Selected' : `0${variant} / ${names[variant - 1]}`}
      </div>
    </section>
  );
}

function Statement({
  children,
  note,
  yellow = false,
}: {
  children: ReactNode;
  note?: string;
  yellow?: boolean;
}) {
  return (
    <section className={`${styles.statement} ${yellow ? styles.yellow : ''}`}>
      <Traces />
      <h2>{children}</h2>
      {note && <p>{note}</p>}
    </section>
  );
}

function Proof({
  board,
  index,
  shutter = false,
}: {
  board: Board;
  index: number;
  shutter?: boolean;
}) {
  const image = (
    <div className={styles.artButton}>
      <ArtImage art={board} />
    </div>
  );
  return (
    <section
      className={`${styles.proof} ${shutter ? styles.proofShutter : ''}`}
      data-proof
    >
      <header>
        <span className={styles.proofNumber}>0{index + 1}</span>
        <div>
          <p className={styles.eyebrow}>{board.kind}</p>
          <h2>{board.title}</h2>
          <p>{board.note}</p>
        </div>
      </header>
      {image}
    </section>
  );
}

function Wall() {
  return (
    <>
      <Motion className={styles.wall} height={250}>
        <div className={styles.wallColumns} aria-hidden="true">
          {[0, 1, 2].map((col) => (
            <div key={col}>
              {[
                ...b.slice(col * 3, col * 3 + 3),
                ...assets.archive.slice(145 + col * 8, 153 + col * 8),
              ].map((art) => (
                <ArtImage key={art.id} art={art} />
              ))}
            </div>
          ))}
        </div>
        <div className={styles.wallCopy}>
          <Number />
          <h2>
            Most of them
            <br />
            weren’t right.
          </h2>
        </div>
      </Motion>
      <Statement note="These weren’t twelve good ideas. They were twelve ways to find out what didn’t work.">
        A dozen at a time.
        <br />
        <em>Still not there.</em>
      </Statement>
      {[b[0], b[3], b[9]].map((board, i) => (
        <Proof key={board.id} board={board} index={i} />
      ))}
    </>
  );
}

function Filmstrip() {
  return (
    <>
      <Motion className={styles.film} height={650}>
        <div className={styles.filmHeader}>
          <p className={styles.eyebrow}>The attempts / Keep scrolling</p>
          <h2>One idea after another.</h2>
          <Number small />
        </div>
        <div className={styles.filmRail}>
          {primary.map((art, i) => (
            <article key={art.id} className={styles.filmFrame}>
              <span className={styles.filmSerial}>TAKE 0{i + 1} / NOT YET</span>
              <ArtImage art={art} />
              <div>
                <h3>{art.title}</h3>
                <p>{art.note}</p>
              </div>
            </article>
          ))}
        </div>
        <div className={styles.track}>
          <i />
        </div>
      </Motion>
      <Statement yellow note="The same robot. The same pose. The same problem.">
        More options
        <br />
        didn’t mean
        <br />
        <em>better options.</em>
      </Statement>
    </>
  );
}

function Annotated() {
  return (
    <>
      <section className={styles.editorialHeading}>
        <Number />
        <div>
          <p className={styles.eyebrow}>Looking back</p>
          <h2>
            Here’s what
            <br />
            I had to fix.
          </h2>
        </div>
      </section>
      <div className={styles.editorial}>
        {[b[10], b[1], b[5], b[3]].map((art, i) => (
          <article key={art.id} className={styles.annotation}>
            <aside>
              <span>0{i + 1}</span>
              <h2>
                {
                  [
                    'The space.',
                    'The hierarchy.',
                    'The repetition.',
                    'The work.',
                  ][i]
                }
              </h2>
              <p>{art.note}</p>
              <div className={styles.ruling} />
            </aside>
            <div className={styles.artButton}>
              <ArtImage art={art} />
              <span className={styles.marginLabel}>
                NOT THE ANSWER / {art.kind}
              </span>
            </div>
          </article>
        ))}
      </div>
      <Statement note="The page needed to make sense before I added another detail.">
        I stopped adding.
        <br />
        <em>I started editing.</em>
      </Statement>
    </>
  );
}

function ScaleWall() {
  return (
    <Motion className={styles.scale} height={320}>
      <div className={styles.scaleWall} aria-hidden="true">
        {[1, 2, 1, 2].map((n, i) => (
          <Image
            unoptimized
            key={i}
            src={`/brand/website-journey/overview-${n}.webp`}
            alt=""
            width="1926"
            height="836"
          />
        ))}
      </div>
      <div className={styles.scaleCopy}>
        <Number />
        <h2>
          And this is only
          <br />
          part of the pile.
        </h2>
      </div>
      <p className={styles.scaleFoot}>
        Original studies from the wider image journey.
      </p>
    </Motion>
  );
}

function Scale() {
  return (
    <>
      <ScaleWall />
      <section className={styles.pair}>
        <div>
          <p className={styles.eyebrow}>Look closer</p>
          <h2>
            The problem
            <br />
            wasn’t a lack
            <br />
            of options.
          </h2>
          <p>There were whole sheets of them.</p>
        </div>
        <div className={styles.artButton}>
          <ArtImage art={b[0]} />
        </div>
      </section>
      <section className={`${styles.pair} ${styles.pairReverse}`}>
        <div>
          <h2>
            I needed
            <br />a page you
            <br />
            could follow.
          </h2>
          <p>The message kept getting lost in the layout.</p>
        </div>
        <div className={styles.artButton}>
          <ArtImage art={b[8]} />
        </div>
      </section>
    </>
  );
}

function ShutterAttempts({ selected = false }: { selected?: boolean }) {
  const attempts = selected
    ? [
        b[0],
        b[3],
        {
          ...b[8],
          title: 'I needed a page you could follow.',
          note: 'The message kept getting lost in the layout.',
        },
      ]
    : [b[0], b[3], b[6]];
  return attempts.map((art, i) => (
    <Motion key={art.id} className={styles.shutterScene} height={220}>
      <div className={styles.shutterHeading} data-attempt={i + 1}>
        <p className={styles.eyebrow}>Attempt / 0{i + 1}</p>
        <h2>{art.title}</h2>
        <p>{art.note}</p>
      </div>
      <div className={styles.shutterFrame}>
        <div className={styles.artButton}>
          <ArtImage art={art} />
        </div>
        <div className={styles.doorLeft} aria-hidden="true" />
        <div className={styles.doorRight} aria-hidden="true" />
      </div>
    </Motion>
  ));
}
function Shutters() {
  return (
    <>
      <Statement note="I kept opening another direction.">
        <span className={styles.statementCount}>1,500 images.</span>
        The next one
        <br />
        might be it.
      </Statement>
      <ShutterAttempts />
    </>
  );
}

function CuttingRoom() {
  return (
    <>
      <Motion className={styles.cutting} height={550}>
        <div className={styles.cuttingCopy}>
          <p className={styles.eyebrow}>The cutting room</p>
          <Number small />
          <h2>
            I didn’t
            <br />
            keep them all.
          </h2>
          <p>
            Whole directions went.
            <br />A few details stayed.
          </p>
        </div>
        <div className={styles.paperStack}>
          {[b[6], b[3], b[1], b[0]].map((art, i) => (
            <article
              className={styles.paper}
              style={{ '--i': i } as Vars}
              key={art.id}
            >
              <header>
                <span>0{4 - i} / EXPLORATION</span>
                <span>NOT YET</span>
              </header>
              <ArtImage art={art} />
              <h3>{art.title}</h3>
            </article>
          ))}
        </div>
      </Motion>
      <Statement note="A clear message. A character with a purpose. Work you can actually see.">
        Less to look at.
        <br />
        <em>More to understand.</em>
      </Statement>
    </>
  );
}

function Shortlist() {
  return (
    <>
      <section className={styles.shortlistIntro}>
        <p className={styles.eyebrow}>The long way round</p>
        <Number />
        <h2>I narrowed it down.</h2>
        <div className={styles.shortlistTicks}>
          {Array.from({ length: 70 }, (_, i) => (
            <i key={i} />
          ))}
        </div>
      </section>
      <Motion className={styles.reel} height={460}>
        <div className={styles.reelSides} aria-hidden="true">
          {[1, 2].map((n) => (
            <Image
              unoptimized
              key={n}
              src={`/brand/website-journey/overview-${n}.webp`}
              alt=""
              width="1926"
              height="836"
            />
          ))}
        </div>
        {[b[0], b[3], b[7]].map((art, i) => (
          <article
            className={styles.reelFrame}
            style={{ '--i': i } as Vars}
            key={art.id}
          >
            <p className={styles.eyebrow}>
              Pass 0{i + 1} / {['The opening', 'The work', 'The story'][i]}
            </p>
            <ArtImage art={art} />
            <h2>{art.title}</h2>
            <p>{art.note}</p>
          </article>
        ))}
      </Motion>
      <section className={styles.shortlistPair}>
        {[b[9], b[10]].map((art, i) => (
          <div className={styles.artButton} key={art.id}>
            <ArtImage art={art} />
            <span>{i === 0 ? 'Too empty.' : 'Too disconnected.'}</span>
          </div>
        ))}
      </section>
      <Statement
        yellow
        note="Not another set of unrelated sections. Three folds that belong together."
      >
        Then the pieces
        <br />
        <em>started to fit.</em>
      </Statement>
    </>
  );
}

function Reveal() {
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    const update = () => {
      frame = 0;
      const progress = Math.max(
        0,
        Math.min(1, -section.getBoundingClientRect().top / (innerHeight * 1.5)),
      );
      const opening = Math.max(0, Math.min(1, (progress - 0.3) / 0.6));
      const radius = Math.hypot(innerWidth, innerHeight) * 1.2 * opening;
      section.style.setProperty('--reveal-radius', radius + 'px');
      section.style.setProperty('--reveal-half', radius / 2 + 'px');
      section.style.setProperty(
        '--reveal-rise',
        (radius * Math.sqrt(3)) / 2 + 'px',
      );
      section.style.setProperty(
        '--title-opacity',
        String(1 - Math.min(1, progress / 0.28)),
      );
      section.dataset.revealed = String(media.matches || progress >= 0.9);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    schedule();
    addEventListener('scroll', schedule, { passive: true });
    addEventListener('resize', schedule);
    media.addEventListener('change', schedule);
    return () => {
      removeEventListener('scroll', schedule);
      removeEventListener('resize', schedule);
      media.removeEventListener('change', schedule);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <section
      ref={sectionRef}
      className={styles.websiteReveal}
      style={
        {
          '--canvas-height': `${assets.folds.reduce((sum, fold) => sum + fold.height / fold.width, 0) * 100}vw`,
        } as Vars
      }
      id="website-reveal"
      aria-label="Website design reveal"
      data-revealed="false"
    >
      <div className={styles.revealCanvas}>
        <div className={styles.landed}>
          <Traces />
          <h2>
            Here’s where
            <br />
            <em>I landed.</em>
          </h2>
        </div>
        <div className={styles.websiteImages}>
          {assets.folds.map((fold) => (
            <figure key={fold.id} data-final-fold={fold.id}>
              {fold.id==='02'?<OrderedSecondFold art={fold}/>:fold.id==='03'?<BoardVariations><ArtImage art={fold} eager /></BoardVariations>:<ArtImage art={fold} eager />}
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
}

export function WebsiteJourney() {
  const [version, setVersion] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const restore = () => {
      const requested = new URLSearchParams(location.search).get(
        'websiteVersion',
      );
      setVersion(
        requested && /^[0-7]$/.test(requested) ? parseInt(requested, 10) : 0,
      );
      if (location.hash === '#part-two')
        requestAnimationFrame(() =>
          sectionRef.current?.scrollIntoView({ behavior: 'instant' }),
        );
    };
    const frame = requestAnimationFrame(restore);
    addEventListener('popstate', restore);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener('popstate', restore);
    };
  }, []);
  // Switch this chapter in place: keep the main journey and its audio mounted.
  const select = (v: number) => {
    setVersion(v);
    const url = new URL(location.href);
    url.searchParams.set('websiteVersion', String(v));
    url.hash = 'part-two';
    history.replaceState(history.state, '', url);
    requestAnimationFrame(() =>
      sectionRef.current?.scrollIntoView({ behavior: 'instant' }),
    );
  };
  return (
    <section
      ref={sectionRef}
      className={styles.experience}
      data-website-page
      data-variant={version || 5}
      data-website-version={version}
      id="part-two"
      aria-label="The journey, part two: the website"
    >
      <details className={styles.versionDock} data-review-dock>
        <summary aria-label="Open website versions">V2 · {version || "S"}</summary>
        <nav aria-label="Website journey versions">
        <span>Website reveal</span>
        <div
          role="tablist"
          aria-label="Selected journey and seven alternatives"
        >
          {['Selected', ...names].map((name, i) => (
            <button
              role="tab"
              key={name}
              title={name}
              aria-label={
                i === 0
                  ? 'Selected website journey'
                  : 'Website version ' + i + ': ' + name
              }
              aria-selected={version === i}
              aria-controls="website-version-panel"
              id={'website-version-' + i}
              tabIndex={version === i ? 0 : -1}
              onKeyDown={(e) => {
                let next = -1;
                if (e.key === 'ArrowRight') next = (version + 1) % 8;
                if (e.key === 'ArrowLeft') next = (version + 7) % 8;
                if (e.key === 'Home') next = 0;
                if (e.key === 'End') next = 7;
                if (next >= 0) {
                  e.preventDefault();
                  select(next);
                  requestAnimationFrame(() =>
                    document
                      .getElementById('website-version-' + next)
                      ?.focus({ preventScroll: true }),
                  );
                }
              }}
              onClick={() => select(i)}
            >
              {i === 0 ? 'Selected' : i}
            </button>
          ))}
        </div>
        </nav>
      </details>
      <div
        role="tabpanel"
        id="website-version-panel"
        aria-labelledby={'website-version-' + version}
        key={version}
      >
        <Intro variant={version} />
        <div
          id="the-attempts"
          data-narrative={
            version === 0 ? 'Selected: V5 / V4 / V5' : names[version - 1]
          }
        >
          {version === 0 && (
            <>
              <ScaleWall />
              <ShutterAttempts selected />
            </>
          )}
          {version === 1 && <Wall />}
          {version === 2 && <Filmstrip />}
          {version === 3 && <Annotated />}
          {version === 4 && <Scale />}
          {version === 5 && <Shutters />}
          {version === 6 && <CuttingRoom />}
          {version === 7 && <Shortlist />}
        </div>
        <Reveal />
      </div>
    </section>
  );
}
