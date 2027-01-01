// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp, attribution, choice } from '../src/navigation';
import { setLang } from '../src/i18n';

let root: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app')!;
});
afterEach(() => setLang('en'));

test('the menu offers the routes and the trainer and shows the attribution', () => {
  createApp(root, {
    valley: () => () => {},
    trainer: () => () => {},
    prepare: () => () => {},
    riding: () => () => {},
    summary: () => () => {},
    sessions: () => () => {},
    settings: () => () => {},
  }).show('menu');
  expect([...root.querySelectorAll('button')].map((b) => b.dataset.screen)).toEqual(['menu', 'sessions', 'settings', 'trainer', undefined]); // the tabs and two actions: test the trainer and import
  expect(root.querySelector('[aria-current=page]')!.textContent).toBe('Routes');
  expect(attribution()).toBe(
    '© OpenStreetMap contributors (ODbL) · © IGN/CNIG (CC BY 4.0) · © Dirección General del Catastro · © Ministerio para la Transición Ecológica y el Reto Demográfico · Outside Spain: Mapzen Terrain Tiles (EU-DEM, Copernicus; SRTM, USGS) and ESA WorldCover (CC BY 4.0)',
  );
  expect(root.textContent).toContain(attribution());
  setLang('es');
  expect(attribution()).toBe(
    '© colaboradores de OpenStreetMap (ODbL) · © IGN/CNIG (CC BY 4.0) · © Dirección General del Catastro · © Ministerio para la Transición Ecológica y el Reto Demográfico · Fuera de España: Mapzen Terrain Tiles (EU-DEM, Copernicus; SRTM, USGS) y ESA WorldCover (CC BY 4.0)',
  );
});

test('on changing screen the previous one is cleaned up once', () => {
  let cleanups = 0;
  const app = createApp(root, {
    valley: () => () => {
      cleanups++;
    },
    trainer: () => () => {},
    prepare: () => () => {},
    riding: () => () => {},
    summary: () => () => {},
    sessions: () => () => {},
    settings: () => () => {},
  });
  app.show('valley');
  app.show('trainer');
  app.show('menu');
  expect(cleanups).toBe(1);
});

test('choosing a route leads to preparing it', () => {
  let isOpen = false;
  const app = createApp(
    root,
    {
      valley: () => () => {},
      trainer: () => () => {},
      prepare: () => {
        isOpen = true;
        return () => {};
      },
      riding: () => () => {},
      summary: () => () => {},
      sessions: () => () => {},
      settings: () => () => {},
    },
    (d, open) => {
      const b = document.createElement('button');
      b.onclick = () => open('abc');
      d.append(b);
    },
  );
  app.show('menu');
  root.querySelector<HTMLButtonElement>('.routes button')!.click();
  expect(isOpen).toBe(true);
  expect(choice.route).toBe('abc');
});
