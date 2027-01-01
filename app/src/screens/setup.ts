import { selectable, type Rival } from '../workout/ghost';
import { sessions, type SavedSession } from '../workout/saved';
import { readSettings } from '../workout/settings';
import { STOCK, expectedMean, total, type Workout } from '../workout/workout';
import { calibrate, durationText } from '../workout/physics';
import type { Mode } from '../workout/target';
import { atFoot, climbList } from '../workout/climbs';
import { store } from '../metrics/store';
import { choice, type Mount } from '../navigation';
import { t as tx, type Key } from '../i18n';
import { header, withFocus, link, row, stepper, group, toggleSwitch, segmented } from '../widgets/list';
import { drawIntervals, workoutSummary } from '../widgets/intervals';
import { drawElevation } from '../widgets/elevation';
import { chooseDashboard } from '../widgets/dashboard';
import { distance, whole, one } from '../widgets/texts';
import { connectStrap, connectTrainer } from '../trainer/connection';
import { sensors } from '../trainer/sensors';
import { requestScene, lend, type List, type Request } from '../valley/borrowed';
import { library, coverImage } from '../route/library';
import type { Route } from '../route/route';
import { chooseWorkout, workouts } from './workouts';

const TRAINER_LABELS = {
    free: 'screens.notConnected',
    connecting: 'screens.searching',
    ready: 'screens.trainerConnected',
    fallen: 'screens.dropped',
    error: 'screens.notConnected',
  } as const satisfies Record<string, Key>,
  HR_LABELS = {
    without: 'screens.optional',
    searching: 'screens.searching',
    items: 'screens.strapConnected',
    dropout: 'screens.dropped',
    error: 'screens.notConnected',
  } as const satisfies Record<string, Key>;
const WHAT: Record<Mode['kind'], Key> = {
  erg: 'screens.whatErg',
  fixed: 'screens.whatFixed',
  gradient: 'screens.whatGradient',
  workout: 'screens.whatWorkout',
};
/** Mode, extras and sensors before setting off. */
export const mountSetup: Mount = (root, goBack, goTo) => {
  root.innerHTML = `<main class="valley preview"><div class="background"></div><section class="panel">${header('')}<p class="card"></p><div class="heights"></div><div class="col"></div></section><section class="ride"><p class="notice" role="status"></p><div class="row"><button data-a="scenery">${tx('screens.seeScenery')}</button><button class="primary" data-a="begin" disabled>${tx('screens.start')}</button></div></section></main>`;
  const $ = <T extends HTMLElement>(q: string) => root.querySelector<T>(q)!,
    left = $('.col'),
    dashboard = chooseDashboard();
  const num = (k: string, d: number) => Number(localStorage.getItem(k)) || d,
    yes = (k: string) => localStorage.getItem(k) === 'true';
  let alive = true,
    r: Route | null = null,
    failure = '',
    simulated = sensors.simulatedOnes,
    seen = '',
    scene: List | null = null,
    request: Request | null = null,
    placedOne = 0,
    pressing = false,
    overdue = false,
    animationId = 0,
    before = 0,
    drawn = 0,
    touched = performance.now(),
    idleState = false,
    slow = 1;
  const calm0 = matchMedia('(prefers-reduced-motion: reduce)').matches || localStorage.getItem('quality') === 'descends';
  let kind = (localStorage.getItem('mode') ?? 'erg') as Mode['kind'],
    intensity = num('intensity', 100),
    fixedOnes = num('fixedOnes', 150),
    scale = num('scale', 100),
    warm = yes('warm'),
    calm = yes('calm'),
    force = num('workoutIntensity', 100),
    workout: Workout = STOCK.find((e) => e.id === localStorage.getItem('workout')) ?? STOCK[2]!,
    dragArea: number | null = null,
    rival: Rival | null = null,
    rivals: Rival[] = [],
    keepGoing = 0,
    start = 0,
    feet: ReturnType<typeof atFoot> = [];
  const changes = (f: () => void) => () => {
    f();
    pressing = false;
    values();
  };
  const values = () => {
    if (!alive || !r) return;
    if (pressing) {
      overdue = true;
      return;
    }
    overdue = false;
    withFocus($('.panel'), redo);
  };
  /** The chosen workout, with its drawing. If it lasts longer than the route, you're told before setting off. */
  const picked = () => {
    const a = readSettings(r),
      q = link(workout.name, workoutSummary(workout, force, a), () => {
        void chooseWorkout(workout.id, a).then(async (e) => {
          if (e) workout = e;
          else if (!STOCK.some((x) => x.id === workout.id))
            workout = await workouts.listItems().then(
              (v) => v.find((x) => x.id === workout.id) ?? STOCK[2]!,
              () => workout,
            );
          localStorage.setItem('workout', workout.id);
          values();
        });
      }),
      d = document.createElement('div');
    d.className = 'drawing';
    d.innerHTML = drawIntervals(workout, force, a);
    q.setAttribute('aria-label', tx('screens.changeWorkout', { name: workout.name }));
    return [q, d];
  };
  const returns = (): string => {
    const a = readSettings(r),
      mass = a.weight + a.bike,
      w = expectedMean(workout, force, a);
    dragArea ??= calibrate(r!, mass).dragArea;
    const s = durationText(r!, () => w, { mass, dragArea }, { m: start, v: 0, until: r!.extent });
    return s < total(workout) ? ` ${tx('screens.routeTooShort', { n: Math.max(1, Math.round(s / 60)) })}` : '';
  };
  const redo = () => {
    if (!r) return;
    const howMuch =
      kind === 'workout'
        ? row(
            tx('screens.intensity'),
            '',
            stepper(tx('screens.intensity'), tx('screens.pct', { v: force }), (s) =>
              changes(() => {
                force = Math.min(130, Math.max(50, force + s * 5));
              })(),
            ),
          )
        : kind === 'erg'
          ? row(
              tx('screens.intensity'),
              '',
              stepper(tx('screens.intensity'), tx('screens.pct', { v: intensity }), (s) =>
                changes(() => {
                  intensity = Math.min(120, Math.max(80, intensity + s * 5));
                })(),
              ),
            )
          : kind === 'fixed'
            ? row(
                tx('screens.target'),
                '',
                stepper(tx('screens.target'), `${fixedOnes} W`, (s) =>
                  changes(() => {
                    fixedOnes = Math.min(400, Math.max(50, fixedOnes + s * 5));
                  })(),
                ),
              )
            : row(
                tx('screens.difficulty'),
                tx('screens.difficultyDetail'),
                stepper(tx('screens.difficulty'), tx('screens.pct', { v: scale }), (s) =>
                  changes(() => {
                    scale = Math.min(100, Math.max(50, scale + s * 10));
                  })(),
                ),
              );
    const mode = group(
      tx('screens.mode'),
      [
        segmented(
          tx('screens.mode'),
          [
            { k: 'erg', n: tx('screens.ergOfRoute'), no: !r.segments },
            { k: 'fixed', n: tx('screens.fixedWatts') },
            { k: 'gradient', n: tx('screens.realGradient') },
            { k: 'workout', n: tx('screens.workout') },
          ],
          kind,
          (k) =>
            changes(() => {
              kind = k as Mode['kind'];
            })(),
        ),
        ...(kind === 'workout' ? picked() : []),
        howMuch,
      ],
      kind === 'workout'
        ? `${tx(WHAT.workout)}${returns()}`
        : r.segments
          ? tx(WHAT[kind])
          : `${tx(WHAT[kind])} ${tx('screens.noPowerData')}`,
    );
    const rows = [
        ...(kind === 'workout'
          ? []
          : [
              row(
                tx('screens.warmUp'),
                tx('screens.warmUpDetail'),
                toggleSwitch(tx('screens.warmUp'), warm, (v) =>
                  changes(() => {
                    warm = v;
                  })(),
                ),
              ),
              row(
                tx('screens.coolDown'),
                tx('screens.coolDownDetail'),
                toggleSwitch(tx('screens.coolDown'), calm, (v) =>
                  changes(() => {
                    calm = v;
                  })(),
                ),
              ),
            ]),
        ...(keepGoing
          ? [
              row(
                tx('screens.continueAt', { km: one(keepGoing / 1000) }),
                tx('screens.continueDetail'),
                toggleSwitch(tx('screens.continueLabel'), !!start && start === keepGoing, (v) =>
                  changes(() => {
                    start = v ? keepGoing : 0;
                    void goToPoint(start);
                  })(),
                ),
              ),
            ]
          : []),
        ...feet.map(({ m, climb: q }) =>
          row(
            tx('screens.climbAt', { km: one(q.start / 1000) }),
            tx('screens.footDetail', { distance: distance(q.until - q.start), pct: one(q.average), m: whole(q.climbGain) }),
            toggleSwitch(tx('screens.footLabel', { km: one(q.start / 1000) }), start === m, (v) =>
              changes(() => {
                start = v ? m : 0;
                void goToPoint(start);
              })(),
            ),
          ),
        ),
      ],
      extras = rows.length ? [group(tx('screens.session'), rows)] : [];
    const s = sensors.session?.state ?? 'free',
      b = sensors.strip?.state ?? 'without',
      connect = (sign: string, no: boolean, seeks: boolean, f: () => void) => {
        const x = document.createElement('button');
        x.className = 'text';
        x.textContent = seeks ? tx('screens.searching') : tx('screens.connect');
        x.disabled = seeks;
        x.setAttribute('aria-label', sign);
        x.addEventListener('click', f);
        return no ? null : x;
      };
    left.replaceChildren(
      group(tx('screens.sensors'), [
        row(
          tx('screens.trainer'),
          tx(TRAINER_LABELS[s]),
          connect(
            tx('screens.connectTrainer'),
            s === 'ready' || s === 'fallen',
            s === 'connecting',
            () => void connectTrainer(simulated, values),
          ),
        ),
        row(
          tx('screens.strap'),
          tx(HR_LABELS[b]),
          connect(
            tx('screens.connectStrap'),
            b === 'items' || b === 'dropout',
            b === 'searching',
            () => void connectStrap(simulated, values),
          ),
        ),
        ...(s === 'free' || s === 'error'
          ? [
              row(
                tx('screens.simulatedData'),
                tx('screens.simulatedDetail'),
                toggleSwitch(tx('screens.simulatedData'), simulated, (v) =>
                  changes(() => {
                    simulated = v;
                  })(),
                ),
              ),
            ]
          : []),
      ]),
      mode,
      ...extras,
    );
    if (rivals.length)
      left.append(
        group(
          tx('screens.ghost'),
          [
            segmented(
              tx('screens.ghost'),
              [
                { k: '', n: tx('screens.ghostNone') },
                ...rivals.map((k) => ({
                  k,
                  n: { ride: tx('screens.ghostRide'), latest: tx('screens.ghostLatest'), best: tx('screens.ghostBest') }[k],
                })),
              ],
              rival ?? '',
              (k) =>
                changes(() => {
                  rival = (k || null) as Rival | null;
                })(),
            ),
          ],
          rival === 'ride' ? tx('screens.ghostWind') : '',
        ),
      );
    left.append(dashboard);
    $('.notice').textContent =
      failure ||
      (s === 'error'
        ? sensors.session!.notice
        : b === 'error'
          ? sensors.strip!.notice
          : s === 'connecting'
            ? tx('screens.searchingTrainer')
            : s === 'free'
              ? tx('screens.connectToStart')
              : '');
    $('.notice').classList.toggle('badly', !!failure || s === 'error' || b === 'error');
    $<HTMLButtonElement>('[data-a=begin]').disabled = !sensors.connected;
    seen = `${s}${b}`;
  };
  /** The background scenery. With no touch for a minute and a half it holds still: no need to spend battery. */
  const onFrame = (t: number) => {
    if (!alive || !scene) return;
    animationId = requestAnimationFrame(onFrame);
    if (idleState || t - drawn < 1000 / 30 - 4) return;
    const dt = Math.min(0.1, (t - before) / 1000);
    before = drawn = t;
    slow = Math.max(0, Math.min(1, slow + (t - touched > 90_000 || calm0 ? -dt / 2 : dt / 2)));
    if (!slow && !scene.scene.world.pending) idleState = true;
    scene.scene.place({ m: start, kmh: 0, rpm: 0, dt: dt * slow, firstOne: false, presents: 1 });
    scene.scene.draw();
  };
  const goToPoint = async (m: number) => {
    if (!scene) return;
    placedOne = m;
    idleState = false;
    touched = performance.now();
    scene.drawingArea.classList.remove('items');
    await scene.scene.goTo(m);
    if (alive) scene.drawingArea.classList.add('items');
  };
  root.firstElementChild!.addEventListener('pointerdown', () => {
    touched = before = performance.now();
    if (!calm0) idleState = false;
  });
  // If something changes with a finger on it, wait for the finger to lift: the tap can't be lost.
  const panel = $('.panel');
  panel.addEventListener('pointerdown', () => {
    pressing = true;
  });
  const releaseIt = () => {
    setTimeout(() => {
      pressing = false;
      if (overdue) values();
    }, 0);
  };
  for (const e of ['pointerup', 'pointercancel']) addEventListener(e, releaseIt);
  const sizeName = () => {
    idleState = false;
  };
  addEventListener('resize', sizeName);
  $('[data-a=goBack]').addEventListener('click', goBack);
  $('[data-a=scenery]').addEventListener('click', () => goTo('valley'));
  $('[data-a=begin]').addEventListener('click', () => {
    for (const [k, v] of Object.entries({
      mode: kind,
      intensity,
      fixedOnes,
      scale,
      workoutIntensity: force,
      workout: workout.id,
      warm,
      calm,
      rival: rival ?? '',
    }))
      localStorage.setItem(k, String(v));
    choice.mode =
      kind === 'erg'
        ? { kind, intensity }
        : kind === 'fixed'
          ? { kind, watts: fixedOnes }
          : kind === 'gradient'
            ? { kind, scale }
            : { kind, intensity: force, scale, workout };
    choice.extras = kind === 'workout' ? { warm: false, calm: false } : { warm, calm };
    choice.rival = rival;
    choice.start = start;
    choice.resume = null;
    if (request) {
      lend(request);
      request = null;
      scene = null;
    }
    goTo('riding');
  });
  // Rebuilt only if the state changes: repainting every second would take away focus and the tap in progress.
  const heartRate = setInterval(() => {
    void sensors
      .tick()
      .catch(() => {})
      .then(() => {
        if (alive && seen !== `${sensors.session?.state ?? 'free'}${sensors.strip?.state ?? 'without'}`) values();
      });
  }, 1000);
  void workouts
    .pickUp()
    .catch(() => [])
    .then(() => workouts.listItems())
    .then((v) => {
      const e = v.find((q) => q.id === localStorage.getItem('workout'));
      if (e && alive) {
        workout = e;
        values();
      }
    })
    .catch(() => {});
  Promise.all([library.open(choice.route), sessions(store, choice.route).catch(() => [] as SavedSession[])])
    .then(async ([{ route, read }, finishedOnes]) => {
      if (!alive) return;
      r = route;
      feet = atFoot(climbList(route));
      if (!route.segments && kind === 'erg') kind = 'fixed';
      rivals = selectable(route, finishedOnes);
      const g = localStorage.getItem('rival') as Rival;
      rival = rivals.includes(g) ? g : null;
      const u = finishedOnes.find((h) => h.closedShut && !h.simulatedOne);
      keepGoing = u && u.m > 200 && u.m < route.extent - 200 ? Math.floor(u.m) : 0;
      $('h1').textContent = route.name;
      $('.card').textContent =
        `${tx('screens.card', { km: one(route.extent / 1000), m: whole(route.climbGain) })}${route.segments ? tx('screens.cardSections', { n: route.segments.length }) : ''}${route.approximate ? ` · ${tx('screens.approximate')}` : ''}`;
      $('.heights').innerHTML = drawElevation(route);
      values();
      const photo = await coverImage(read);
      if (photo && alive) {
        $('.background').style.backgroundImage = `url(${photo})`;
      }
      if (!alive) {
        if (photo) URL.revokeObjectURL(photo);
        return;
      }
      request = requestScene(route, read, (placedOne = start));
      const p = await request.promise.catch(() => null);
      if (photo) setTimeout(() => URL.revokeObjectURL(photo), 1500);
      if (!p || !alive || !request) return; // without 3D, the photo stays
      p.drawingArea.addEventListener('webglcontextlost', () => {
        if (!scene) return;
        cancelAnimationFrame(animationId);
        scene = null;
        request?.release();
        request = null;
        p.drawingArea.remove();
        p.mapView.remove();
      });
      if (placedOne !== start) await p.scene.goTo((placedOne = start));
      if (!alive || !request) return;
      scene = p;
      if (import.meta.env.DEV) Object.assign(window, { __demo: { ready: true } });
      $('.background').after(p.drawingArea, p.mapView);
      before = drawn = performance.now();
      p.scene.place({ m: start, kmh: 0, rpm: 0, dt: 0.1, firstOne: false, presents: 1 });
      p.scene.draw();
      requestAnimationFrame(() => p.drawingArea.classList.add('items'));
      animationId = requestAnimationFrame(onFrame);
    })
    .catch((x: unknown) => {
      failure = x instanceof Error ? x.message : tx('screens.couldNotOpen');
      $('.notice').textContent = failure;
    });
  return () => {
    alive = false;
    clearInterval(heartRate);
    cancelAnimationFrame(animationId);
    for (const e of ['pointerup', 'pointercancel']) removeEventListener(e, releaseIt);
    removeEventListener('resize', sizeName);
    request?.release();
  };
};
