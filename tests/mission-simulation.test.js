'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Astronomy = require('../astronomy.js');
const missions = require('../src/data/missions.js');
const simulation = require('../src/core/mission-simulation.js');

const earthOrbitIds = ['sputnik-1', 'vostok-1', 'vostok-6', 'voskhod-2'];
const lunarIds = ['luna-2', 'luna-9', 'apollo-11', 'apollo-13', 'luna-17-lunokhod-1'];
const interplanetaryIds = ['mariner-2', 'venera-7', 'mars-3', 'mariner-10', 'viking-1'];
const readyIds = [...earthOrbitIds, ...lunarIds, ...interplanetaryIds, 'voyager-1', 'voyager-2'];

test('готовые миссии показывают подпись при возвращении, посадке или пролёте', () => {
    const encounters = [
        ['sputnik-1', .99, 'Earth', 'Сгорание в атмосфере'],
        ['vostok-1', 1, 'Earth', 'Посадка'],
        ['vostok-6', 1, 'Earth', 'Посадка'],
        ['voskhod-2', 1, 'Earth', 'Посадка'],
        ['luna-2', 1, 'Moon', 'Столкновение'],
        ['luna-9', .56, 'Moon', 'На поверхности'],
        ['apollo-11', .6, 'Moon', 'На поверхности'],
        ['apollo-13', .65, 'Moon', 'Пролёт'],
        ['luna-17-lunokhod-1', .48, 'Moon', 'На орбите'],
        ['mariner-2', .88, 'Venus', 'Пролёт', 34854],
        ['mariner-10', .18, 'Venus', 'Пролёт', 5768],
        ['mariner-10', .3, 'Mercury', 'Пролёт', 703],
        ['mariner-10', .56, 'Mercury', 'Пролёт', 48069],
        ['mariner-10', .88, 'Mercury', 'Пролёт', 327],
        ['venera-7', .94, 'Venus', 'На поверхности'],
        ['mars-3', .73, 'Mars', 'На поверхности'],
        ['viking-1', .54, 'Mars', 'Выход на орбиту', 1500],
        ['voyager-1', .34, 'Jupiter', 'Пролёт', 276944],
        ['voyager-2', .76, 'Neptune', 'Пролёт', 4476]
    ];
    assert.deepEqual(new Set(encounters.map(([id]) => id)), new Set(readyIds));
    for (const [id, progress, body, label, altitudeKm] of encounters) {
        const mission = missions.find(item => item.id === id);
        const position = simulation.positionAtProgress(mission, progress);
        const annotation = simulation.approachAnnotation(mission, progress, position, true);
        assert.deepEqual(annotation, { body, label, ...(altitudeKm === undefined ? {} : { altitudeKm }) }, id);
    }
});

test('подготовлены четыре околоземные, пять лунных и семь межпланетных миссий', () => {
    const ready = missions.filter(mission => mission.dataStatus === 'trajectory-ready');
    assert.deepEqual(ready.map(mission => mission.id), readyIds);
    ready.forEach(mission => {
        assert.ok(['schematic', 'event-reconstructed'].includes(mission.trajectory.accuracy));
        assert.ok(simulation.primarySegment(mission));
        assert.ok(mission.vehicle.facts.length >= 3);
    });
});

test('Mariner 10 проходит Венеру и три встречи с Меркурием в единой километровой шкале', () => {
    const mission = missions.find(item => item.id === 'mariner-10');
    const segment = simulation.heliocentricTransferSegment(mission);
    assert.equal(segment.encounters.length, 4);
    const start = simulation.positionAtProgress(mission, 0);
    const earth = simulation.heliocentricBodyPosition(mission, 'Earth', 0);
    assert.ok(Math.abs(Math.hypot(start.x - earth.x, start.y - earth.y, start.z - earth.z)
        - segment.presentationOriginOffsetAu) < 1e-10);

    assert.deepEqual(segment.encounters.map(encounter => encounter.closestApproachKm), [5768, 703, 48069, 327]);
    segment.encounters.forEach(encounter => {
        const craft = simulation.positionAtProgress(mission, encounter.progress);
        const body = simulation.heliocentricBodyPosition(mission, encounter.body, encounter.progress);
        const heightAt = progress => {
            const position = simulation.positionAtProgress(mission, progress);
            const planet = simulation.heliocentricBodyPosition(mission, encounter.body, progress);
            return Math.hypot(position.x - planet.x, position.y - planet.y)
                * segment.presentationKmPerAu - encounter.radiusKm;
        };
        assert.ok(Math.abs(heightAt(encounter.progress) - encounter.closestApproachKm) < .01,
            `${encounter.body} ${encounter.progress}: физический радиус и высота пролёта`);
        assert.equal(craft.z, body.z);
        for (let step = -100; step <= 100; step += 1) {
            if (step === 0) continue;
            assert.ok(heightAt(encounter.progress + step / 2000) > encounter.closestApproachKm,
                `${encounter.body} ${encounter.progress}: пролёт должен быть минимумом расстояния`);
        }

        const before = simulation.positionAtProgress(mission, encounter.progress - .0005);
        const after = simulation.positionAtProgress(mission, encounter.progress + .0005);
        const incoming = Math.atan2(craft.y - before.y, craft.x - before.x);
        const outgoing = Math.atan2(after.y - craft.y, after.x - craft.x);
        const turn = Math.abs(Math.atan2(Math.sin(outgoing - incoming), Math.cos(outgoing - incoming)));
        assert.ok(turn < .08, `${encounter.body} ${encounter.progress}: в точке встречи не должно быть угла`);
    });

    const mariner2 = missions.find(item => item.id === 'mariner-2');
    const mariner2Segment = simulation.heliocentricTransferSegment(mariner2);
    const venusEncounter = segment.encounters[0];
    assert.equal(simulation.heliocentricCameraState(mission, venusEncounter.progress).zoom,
        simulation.heliocentricCameraState(mariner2, mariner2Segment.encounterProgress).zoom);
    const oldSurfaceGap = mariner2Segment.presentationClosestApproachAu
        - mariner2Segment.targetRadiusKm / mariner2Segment.presentationKmPerAu;
    const newSurfaceGap = venusEncounter.closestApproachKm / segment.presentationKmPerAu;
    assert.ok(Math.abs(oldSurfaceGap / newSurfaceGap - 34854 / 5768) < .02,
        'просвет Mariner 10 у Венеры должен быть почти в шесть раз меньше, чем у Mariner 2');
});

test('Mariner 10 делает по полному обороту вокруг Солнца между пролётами Меркурия', () => {
    const mission = missions.find(item => item.id === 'mariner-10');
    const encounters = simulation.heliocentricTransferSegment(mission).encounters.slice(1);
    for (let index = 1; index < encounters.length; index += 1) {
        const start = encounters[index - 1].progress;
        const end = encounters[index].progress;
        let previous = -Infinity;
        let total = 0;
        for (let sample = 0; sample <= 360; sample += 1) {
            const point = simulation.positionAtProgress(mission, start + (end - start) * sample / 360);
            const angle = Math.atan2(point.y, point.x);
            if (sample > 0) {
                const delta = Math.atan2(Math.sin(angle - previous), Math.cos(angle - previous));
                assert.ok(delta > 0, 'космический аппарат движется вокруг Солнца в одном направлении');
                total += delta;
            }
            previous = angle;
        }
        assert.ok(Math.abs(total - 2 * Math.PI) < .21);
    }
});

test('карточки межпланетных событий появляются у ключевых точек и показывают высоты пролётов', () => {
    const expected = {
        'mariner-2': ['earth-overtake', 'venus-flyby', 'solar-perihelion'],
        'mariner-10': ['venus-assist', 'mercury-flyby-1', 'mercury-flyby-2', 'mercury-flyby-3'],
        'venera-7': ['entry', 'landing'],
        'mars-3': ['separation', 'landing', 'signal-loss'],
        'viking-1': ['mars-orbit', 'separation', 'landing']
    };
    for (const [id, eventIds] of Object.entries(expected)) {
        const mission = missions.find(item => item.id === id);
        for (const eventId of eventIds) {
            const event = mission.events.find(item => item.id === eventId);
            assert.equal(simulation.heliocentricKeyEvent(mission, event.simulationProgress).id, eventId);
        }
    }
    const mariner = missions.find(item => item.id === 'mariner-10');
    assert.equal(simulation.heliocentricKeyEvent(mariner, .44), null);
    for (const encounter of simulation.heliocentricTransferSegment(mariner).encounters) {
        const scene = simulation.flybyCloseup(mariner, encounter.progress);
        assert.ok(Math.abs(Math.hypot(scene.closest.x, scene.closest.y) - scene.radiusKm - scene.altitudeKm) < .1);
    }
});

test('диски внутренних планет имеют единый масштаб, а просвет Mariner 2 читается на карте', () => {
    const mission = missions.find(item => item.id === 'mariner-2');
    const segment = simulation.heliocentricTransferSegment(mission);
    const radius = body => simulation.innerPlanetDisplayRadius(body, 500, segment.presentationKmPerAu);
    assert.ok(radius('Earth') > radius('Venus') && radius('Venus') > radius('Mars') && radius('Mars') > radius('Mercury'));
    assert.ok(Math.abs(radius('Venus') / radius('Earth') - .95) < .001);

    let previousRange = Infinity;
    for (let step = 0; step <= 1000; step += 1) {
        const progress = step / 1000;
        const craft = simulation.heliocentricDisplayPosition(mission, progress);
        const planet = simulation.heliocentricBodyPosition(mission, 'Venus', progress);
        const range = Math.hypot(craft.x - planet.x, craft.y - planet.y);
        assert.ok(progress <= segment.encounterProgress ? range < previousRange : range > previousRange, String(progress));
        if (progress === segment.encounterProgress) {
            assert.ok(range * 500 - radius('Venus') > 25);
        }
        previousRange = range;
    }
});

test('межпланетные аппараты начинают у края Земли и сразу удаляются с нужной стороны', () => {
    const trailing = new Set(['mariner-2', 'venera-7', 'mariner-10']);
    for (const id of interplanetaryIds) {
        const mission = missions.find(item => item.id === id);
        const segment = simulation.heliocentricTransferSegment(mission);
        const start = simulation.positionAtProgress(mission, 0);
        const earth = simulation.heliocentricBodyPosition(mission, 'Earth', 0);
        const next = simulation.positionAtProgress(mission, .0001);
        const movedEarth = simulation.heliocentricBodyPosition(mission, 'Earth', .0001);
        const dx = start.x - earth.x;
        const dy = start.y - earth.y;
        const dot = dx * (movedEarth.x - earth.x) + dy * (movedEarth.y - earth.y);
        assert.ok(Math.abs(Math.hypot(dx, dy) - segment.presentationOriginOffsetAu) < 1e-10, id);
        assert.equal(dot < 0, trailing.has(id), id);
        assert.ok(Math.hypot(next.x - movedEarth.x, next.y - movedEarth.y)
            > segment.presentationOriginOffsetAu, id);
    }
});

test('Марс-3 идёт прямо к поверхности без ложной орбиты посадочного аппарата', () => {
    const mission = missions.find(item => item.id === 'mars-3');
    const segment = simulation.heliocentricTransferSegment(mission);
    const start = simulation.positionAtProgress(mission, 0);
    const earth = simulation.heliocentricBodyPosition(mission, 'Earth', 0);
    assert.ok(Math.abs(Math.hypot(start.x - earth.x, start.y - earth.y, start.z - earth.z)
        - segment.presentationOriginOffsetAu) < 1e-10);
    assert.equal(simulation.positionAtProgress(mission, .7).phase, 'interplanetary-cruise');
    assert.equal(simulation.positionAtProgress(mission, .72).phase, 'planetary-surface');
    assert.equal(segment.arrivalMode, 'landing');
    assert.equal(segment.encounterHemisphere, 'trajectory');
    assert.equal(simulation.secondaryOrbiterAtProgress(mission, .67), null);
    assert.equal(simulation.secondaryOrbiterAtProgress(mission, .7).phase, 'orbiter-approach');
    assert.equal(simulation.secondaryOrbiterAtProgress(mission, .75).phase, 'planetary-orbit');
});

test('след орбитального аппарата Марса-3 начинается при разделении и заканчивается у маркера', () => {
    const mission = missions.find(item => item.id === 'mars-3');
    const { secondaryOrbiter: orbiter } = simulation.heliocentricTransferSegment(mission);
    assert.deepEqual(simulation.secondaryOrbiterTrail(mission, .67), []);
    assert.deepEqual(simulation.secondaryOrbiterTrail(mission, orbiter.separationProgress), []);
    const approach = simulation.secondaryOrbiterTrail(mission, .7);
    const orbit = simulation.secondaryOrbiterTrail(mission, .82);
    assert.ok(approach.length > 1 && orbit.length > approach.length);
    assert.ok(approach.every(point => point.phase === 'orbiter-approach'));
    assert.deepEqual(orbit[0], approach[0]);
    assert.equal(orbit.at(-1).phase, 'planetary-orbit');
    const mars = simulation.heliocentricBodyPosition(mission, 'Mars', .82);
    const position = simulation.secondaryOrbiterAtProgress(mission, .82);
    assert.ok(Math.hypot(mars.x + orbit.at(-1).x - position.x, mars.y + orbit.at(-1).y - position.y) < 1e-10);
    assert.equal(simulation.secondaryOrbiterTrail(mission, 1).at(-1).phase, 'planetary-orbit');
});

test('вблизи планеты пульсирующий маркер аппарата меньше её диска', () => {
    for (const radius of [1, 2, 4, 8, 16]) {
        const near = Math.max(16, 8 * radius);
        const nearScale = simulation.approachMarkerScale(near, radius);
        const transitionScale = simulation.approachMarkerScale(near * 1.5, radius);
        assert.ok(5.5 * 1.15 * nearScale < radius);
        assert.ok(transitionScale > nearScale && transitionScale < 1);
        assert.equal(simulation.approachMarkerScale(near * 2, radius), 1);
    }
});

test('Viking 1 сначала выходит на вытянутую орбиту Марса, затем садится', () => {
    const mission = missions.find(item => item.id === 'viking-1');
    const segment = simulation.heliocentricTransferSegment(mission);
    assert.equal(segment.arrivalMode, 'orbit-landing');
    assert.equal(simulation.positionAtProgress(mission, .54).phase, 'planetary-orbit');
    assert.equal(simulation.positionAtProgress(mission, .6).phase, 'planetary-orbit');
    assert.equal(simulation.positionAtProgress(mission, .7).phase, 'atmospheric-entry');
    assert.equal(simulation.positionAtProgress(mission, .73).phase, 'planetary-surface');
    assert.equal(simulation.positionAtProgress(mission, 1).phase, 'planetary-surface');
    assert.equal(simulation.secondaryOrbiterAtProgress(mission, .74).phase, 'planetary-orbit');

    const mars = simulation.heliocentricBodyPosition(mission, 'Mars', .54);
    const insertion = simulation.positionAtProgress(mission, .54);
    const displayedRadiusKm = Math.hypot(
        insertion.x - mars.x, insertion.y - mars.y, insertion.z - mars.z
    ) * segment.presentationKmPerAu;
    assert.ok(Math.abs(displayedRadiusKm - (segment.targetRadiusKm + 1500)) < 2,
        'перицентр должен использовать ту же километровую шкалу, что размер Марса');
});

test('солнечная дуга Viking 1 подходит слева и продолжает направление первого витка на карте', () => {
    const mission = missions.find(item => item.id === 'viking-1');
    const { encounterProgress } = simulation.heliocentricTransferSegment(mission);
    const mars = simulation.heliocentricBodyPosition(mission, 'Mars', encounterProgress);
    const before = simulation.heliocentricDisplayPosition(mission, encounterProgress - .001);
    const insertion = simulation.heliocentricDisplayPosition(mission, encounterProgress);
    const firstOrbit = simulation.targetOperationOffset(mission, encounterProgress + .001);
    const incoming = [insertion.x - before.x, before.y - insertion.y];
    const outgoing = [mars.x + firstOrbit.x - insertion.x, insertion.y - mars.y - firstOrbit.y];
    assert.ok(insertion.x < mars.x);
    assert.ok(incoming[1] > 0 && outgoing[1] > 0, 'оба участка направлены вниз на экране');
    const alignment = (incoming[0] * outgoing[0] + incoming[1] * outgoing[1])
        / (Math.hypot(...incoming) * Math.hypot(...outgoing));
    assert.ok(alignment > .998, `экранные касательные перелёта и орбиты: ${alignment}`);
});

test('витки Viking 1 замыкаются относительно Марса, и после посадки дата на карте останавливается', () => {
    const mission = missions.find(item => item.id === 'viking-1');
    const segment = simulation.heliocentricTransferSegment(mission);
    const { encounterProgress, targetOperation: operation, presentationKmPerAu } = segment;
    const turn = (operation.descentStartProgress - encounterProgress) / operation.displayTurns;
    const insertion = simulation.targetOperationOffset(mission, encounterProgress);
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    assert.ok(distance(insertion, simulation.targetOperationOffset(mission, encounterProgress + turn)) < 1e-10);
    assert.ok(distance(insertion, simulation.targetOperationOffset(mission, operation.descentStartProgress)) < 1e-10);
    for (const [phase, altitude] of [[.5, operation.apoapsisKm], [1.5, operation.scoutApoapsisKm]]) {
        const offset = simulation.targetOperationOffset(mission, encounterProgress + turn * phase);
        assert.ok(Math.abs(Math.hypot(offset.x, offset.y) * presentationKmPerAu
            - segment.targetRadiusKm - altitude) < 1e-6);
    }
    const mapProgress = simulation.visualProgressAtProgress(mission, 1);
    assert.equal(mapProgress, operation.landingProgress);
    assert.equal(simulation.visualProgressAtProgress(mission, .6), .6);
    assert.equal(simulation.missionDateAtProgress(mission, mapProgress).toISOString(),
        '1976-07-20T11:53:06.000Z');
    assert.equal(simulation.secondaryOrbiterAtProgress(mission, mapProgress).phase, 'planetary-orbit');
    assert.equal(simulation.heliocentricKeyEvent(mission, 1).id, 'mission-end');
    assert.equal(simulation.visualProgressAtProgress(missions.find(item => item.id === 'mars-3'), 1), 1);
});

test('орбитальный аппарат Viking 1 продолжает витки вокруг неподвижного Марса до конца рассказа', () => {
    const mission = missions.find(item => item.id === 'viking-1');
    const { targetOperation, secondaryOrbiter, targetBody, targetRadiusKm, presentationKmPerAu }
        = simulation.heliocentricTransferSegment(mission);
    const landing = targetOperation.landingProgress;
    const mars = simulation.heliocentricBodyPosition(mission, targetBody, landing);
    const period = (secondaryOrbiter.endProgress - secondaryOrbiter.separationProgress) / secondaryOrbiter.displayTurns;
    const orbiter = progress => simulation.secondaryOrbiterAtProgress(mission, progress);
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const before = orbiter(landing - .000001);
    const atLanding = orbiter(landing);
    const after = orbiter(landing + .000001);
    assert.ok(distance(before, atLanding) < .00001 && distance(atLanding, after) < .00001);
    assert.ok(distance(orbiter(landing), orbiter(landing + period)) < 1e-10);
    assert.ok(distance(orbiter(landing), orbiter(landing + period / 2)) > .01);
    for (const progress of [.8, .9, 1]) {
        const point = orbiter(progress);
        const radiusKm = distance(point, mars) * presentationKmPerAu;
        assert.ok(radiusKm >= targetRadiusKm + secondaryOrbiter.periapsisKm - .001);
        assert.ok(radiusKm <= targetRadiusKm + secondaryOrbiter.apoapsisKm + .001);
        assert.equal(simulation.visualProgressAtProgress(mission, progress), landing);
    }
});

test('Венера-7 стартует с края движущейся Земли и садится на ночной стороне Венеры', () => {
    const mission = missions.find(item => item.id === 'venera-7');
    const segment = simulation.heliocentricTransferSegment(mission);
    assert.equal(segment.departureProgress, 0);
    assert.equal(segment.arrivalMode, 'landing');
    assert.equal(segment.encounterHemisphere, 'night');
    assert.equal(segment.closestApproachKm, 0);
    assert.ok(Math.abs(
        segment.presentationClosestApproachAu * segment.presentationKmPerAu
        - segment.targetRadiusKm
    ) < 1, 'посадка должна совпадать с радиусом Венеры в линейной локальной шкале');

    const start = simulation.positionAtProgress(mission, 0);
    const earth = simulation.heliocentricBodyPosition(mission, 'Earth', 0);
    assert.ok(Math.abs(
        Math.hypot(start.x - earth.x, start.y - earth.y, start.z - earth.z)
        - segment.presentationOriginOffsetAu
    ) < 1e-10, 'стартовая точка должна касаться экранного маркера Земли');
    assert.notDeepEqual(
        simulation.heliocentricBodyPosition(mission, 'Earth', 0),
        simulation.heliocentricBodyPosition(mission, 'Earth', .01),
        'Земля должна двигаться с первого кадра'
    );

    const landing = simulation.positionAtProgress(mission, segment.encounterProgress);
    const venus = simulation.heliocentricBodyPosition(mission, 'Venus', segment.encounterProgress);
    const relative = { x: landing.x - venus.x, y: landing.y - venus.y, z: landing.z - venus.z };
    assert.ok(Math.abs(Math.hypot(relative.x, relative.y, relative.z)
        - segment.presentationClosestApproachAu) < 1e-8);
    assert.ok(relative.x * venus.x + relative.y * venus.y + relative.z * venus.z > 0,
        'посадка должна быть на ночной, противоположной Солнцу стороне');
    assert.equal(landing.phase, 'planetary-surface');
    assert.equal(simulation.positionAtProgress(mission, 1).phase, 'planetary-surface');
});

test('Mariner 2 обгоняет Землю, пролетает у Венеры 14 декабря и достигает перигелия 28 декабря', () => {
    const mission = missions.find(item => item.id === 'mariner-2');
    const segment = simulation.heliocentricTransferSegment(mission);
    assert.ok(segment);
    assert.equal(segment.originBody, 'Earth');
    assert.equal(segment.targetBody, 'Venus');
    assert.equal(segment.departureProgress, 0);
    assert.equal(segment.encounterProgress, 0.88);

    const start = simulation.positionAtProgress(mission, 0);
    const earth = simulation.heliocentricBodyPosition(mission, 'Earth', 0);
    assert.ok(Math.abs(
        Math.hypot(start.x - earth.x, start.y - earth.y, start.z - earth.z)
        - segment.presentationOriginOffsetAu
    ) < 1e-10, 'показ начинается рядом с Землёй, уже после разгона');
    assert.equal(start.phase, 'interplanetary-cruise');
    assert.equal(simulation.positionAtProgress(mission, 0.06).phase, 'interplanetary-cruise');
    assert.equal(simulation.positionAtProgress(mission, 0.5).phase, 'interplanetary-cruise');
    assert.equal(simulation.positionAtProgress(mission, 0.9).phase, 'planetary-flyby');
    assert.notDeepEqual(
        simulation.heliocentricBodyPosition(mission, 'Earth', 0),
        simulation.heliocentricBodyPosition(mission, 'Earth', .01),
        'Земля движется с первого кадра межпланетной сцены'
    );

    const encounter = simulation.positionAtProgress(mission, segment.encounterProgress);
    const venus = simulation.heliocentricBodyPosition(mission, 'Venus', segment.encounterProgress);
    assert.equal(segment.closestApproachReference, 'surface');
    assert.equal(segment.targetRadiusKm, 6051.8);
    assert.ok(Math.abs(
        segment.presentationClosestApproachAu * segment.presentationKmPerAu
        - (segment.targetRadiusKm + segment.closestApproachKm)
    ) < 1, 'размер Венеры и высота пролёта должны использовать одну линейную шкалу');
    assert.equal(
        simulation.missionDateAtProgress(mission, segment.encounterProgress).toISOString(),
        '1962-12-14T19:59:28.000Z'
    );
    assert.ok(Math.abs(
        Math.hypot(encounter.x - venus.x, encounter.y - venus.y, encounter.z - venus.z)
        - (segment.closestApproachKm + segment.targetRadiusKm) / 149597870.7
    ) < 1e-8, 'на обзорной карте используется фактический отступ в астрономических единицах');
    const venusRadius = Math.hypot(venus.x, venus.y, venus.z);
    const sunward = { x: -venus.x / venusRadius, y: -venus.y / venusRadius, z: -venus.z / venusRadius };
    const relative = { x: encounter.x - venus.x, y: encounter.y - venus.y, z: encounter.z - venus.z };
    assert.ok(
        relative.x * sunward.x + relative.y * sunward.y + relative.z * sunward.z > 0,
        'точка пролёта должна находиться на освещённой стороне Венеры'
    );
    const venusDistance = progress => {
        const point = simulation.positionAtProgress(mission, progress);
        const body = simulation.heliocentricBodyPosition(mission, 'Venus', progress);
        return Math.hypot(point.x - body.x, point.y - body.y, point.z - body.z);
    };
    assert.ok(venusDistance(.86) > venusDistance(.87));
    assert.ok(venusDistance(.87) > venusDistance(.88));
    assert.ok(venusDistance(.89) > venusDistance(.88));
    assert.ok(venusDistance(.9) > venusDistance(.89), 'встреча должна быть ближайшей точкой пролёта');
    let before = venusDistance(0);
    for (let sample = 1; sample <= 1000; sample += 1) {
        const progress = sample / 1000;
        const distance = venusDistance(progress);
        assert.ok(progress <= .88 ? distance < before : distance > before, `дистанция при progress=${progress}`);
        before = distance;
    }

    const relativeLongitude = progress => {
        const earth = simulation.heliocentricBodyPosition(mission, 'Earth', progress);
        const craft = simulation.positionAtProgress(mission, progress);
        return Math.atan2(earth.x * craft.y - earth.y * craft.x, earth.x * craft.x + earth.y * craft.y);
    };
    assert.ok(relativeLongitude(.1) < relativeLongitude(0));
    assert.ok(relativeLongitude(.55) < 0 && relativeLongitude(.57) > 0);
    const solarRange = progress => {
        const point = simulation.positionAtProgress(mission, progress);
        return Math.hypot(point.x, point.y, point.z) * 149597870.7;
    };
    assert.ok(Math.abs(solarRange(.963) - 105420000) < 1000);
    assert.ok(solarRange(.95) > solarRange(.963) && solarRange(.98) > solarRange(.963));
    assert.ok(Math.abs(venusDistance(1) * 149597870.7 - 8994000) < 150000);
    const closeup = simulation.flybyCloseup(mission);
    assert.ok(Math.abs(Math.hypot(closeup.closest.x, closeup.closest.y) - closeup.radiusKm - 34854) < .1);
    assert.ok(closeup.points.every((point, index) => index === 24
        || Math.hypot(point.x, point.y) > Math.hypot(closeup.closest.x, closeup.closest.y)));

    const heading = progress => {
        const before = simulation.positionAtProgress(mission, progress - .001);
        const after = simulation.positionAtProgress(mission, progress + .001);
        return Math.atan2(after.y - before.y, after.x - before.x);
    };
    const headingBefore = heading(.879);
    const headingAfter = heading(.881);
    assert.ok(Math.abs(Math.atan2(
        Math.sin(headingAfter - headingBefore),
        Math.cos(headingAfter - headingBefore)
    )) < .02, 'у Венеры не должно быть программного излома или второго манёвра');

    const startCamera = simulation.heliocentricCameraState(mission, 0, 1);
    const cruiseCamera = simulation.heliocentricCameraState(mission, .5, 1);
    const enlargedCamera = simulation.heliocentricCameraState(mission, .5, 1.5);
    assert.equal(startCamera.automaticZoom, 6);
    assert.equal(cruiseCamera.automaticZoom, 3);
    assert.equal(enlargedCamera.zoom, 4.5);
    assert.equal(cruiseCamera.followProgress, 1);
});

test('околоземные миссии заканчиваются посадкой или сгоранием над Землёй', () => {
    earthOrbitIds.forEach(id => {
        const mission = missions.find(item => item.id === id);
        const start = simulation.positionAtProgress(mission, 0);
        const middle = simulation.positionAtProgress(mission, 0.5);
        const finish = simulation.positionAtProgress(mission, 1);
        assert.ok(Math.abs(start.radiusKm - simulation.EARTH_RADIUS_KM) < 1e-6, `${id}: старт`);
        assert.ok(middle.radiusKm > simulation.EARTH_RADIUS_KM, `${id}: орбита`);
        const burnsUp = id === 'sputnik-1';
        const finalAltitude = finish.radiusKm - simulation.EARTH_RADIUS_KM;
        if (burnsUp) {
            assert.ok(finalAltitude > 0 && finalAltitude < 100);
            assert.equal(simulation.approachAnnotation(mission, 1, finish).label, 'Спутник сгорел в атмосфере');
        } else {
            assert.ok(Math.abs(finalAltitude) < 1e-6, `${id}: посадка`);
        }
        assert.equal(start.phase, 'launch');
        assert.equal(middle.phase, 'orbit');
        assert.equal(finish.phase, burnsUp ? 'burn-up' : 'return');
        for (let step = 0; step <= 100; step += 1) {
            const position = simulation.positionAtProgress(mission, step / 100);
            assert.ok(position.radiusKm >= simulation.EARTH_RADIUS_KM - 1e-6, `${id}: ${step}`);
        }
    });
});

test('взлёт переходит в орбиту по общей касательной на экране', () => {
    for (const id of earthOrbitIds) {
        const mission = missions.find(item => item.id === id);
        const { launchProgress, apogeeKm } = simulation.orbitalSegment(mission).orbit;
        const screenPoint = progress => {
            const { angle, radiusKm } = simulation.positionAtProgress(mission, progress);
            const radius = 78 + (radiusKm - simulation.EARTH_RADIUS_KM) / apogeeKm * 24;
            return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
        };
        const before = screenPoint(launchProgress - .00001);
        const joint = screenPoint(launchProgress);
        const after = screenPoint(launchProgress + .00001);
        const incoming = { x: joint.x - before.x, y: joint.y - before.y };
        const outgoing = { x: after.x - joint.x, y: after.y - joint.y };
        const angle = Math.atan2(incoming.x * outgoing.y - incoming.y * outgoing.x,
            incoming.x * outgoing.x + incoming.y * outgoing.y);
        assert.ok(Math.abs(angle) < .001, `${id}: угол стыка ${angle} рад`);
    }
});

test('точки посадки смещены от Байконура на длину географической дуги', () => {
    const expected = [
        ['vostok-1', -1404.5, .72],
        ['vostok-6', 1474.3, .95],
        ['voskhod-2', -1605.3, .94]
    ];
    for (const [id, distanceKm, descentStart] of expected) {
        const mission = missions.find(item => item.id === id);
        const position = progress => simulation.positionAtProgress(mission, progress);
        const offset = position(1).angle - position(0).angle;
        const signedArc = Math.atan2(Math.sin(offset), Math.cos(offset)) * simulation.EARTH_RADIUS_KM;
        assert.ok(Math.abs(signedArc - distanceKm) < .1, `${id}: дуга ${signedArc} км`);
        const before = position(descentStart - .000001);
        const joint = position(descentStart);
        const after = position(descentStart + .000001);
        assert.ok(Math.abs((after.angle - joint.angle) - (joint.angle - before.angle)) < 1e-8, id);
        assert.ok(Math.abs((after.radiusKm - joint.radiusKm) - (joint.radiusKm - before.radiusKm)) < .00001, id);
        for (let step = 1; step <= 100; step += 1) {
            const previous = descentStart + (1 - descentStart) * (step - 1) / 100;
            const current = descentStart + (1 - descentStart) * step / 100;
            assert.ok(position(current).angle > position(previous).angle, `${id}: разворот на спуске`);
        }
    }
});

test('угловое движение на орбите равномерно, а посадка учитывает профиль спуска', () => {
    earthOrbitIds.forEach(id => {
        const mission = missions.find(item => item.id === id);
        const samples = [0.2, 0.3, 0.4].map(progress => simulation.positionAtProgress(mission, progress));
        const firstStep = samples[1].angle - samples[0].angle;
        const secondStep = samples[2].angle - samples[1].angle;
        assert.ok(Math.abs(firstStep - secondStep) < 1e-10, `${id}: равномерный угол`);

        const beforeLanding = simulation.positionAtProgress(mission, 0.999);
        const landing = simulation.positionAtProgress(mission, 1);
        const tangentialDistance = simulation.EARTH_RADIUS_KM * (landing.angle - beforeLanding.angle);
        const radialDistance = beforeLanding.radiusKm - landing.radiusKm;
        if (id === 'voskhod-2') {
            const { apogeeKm } = simulation.orbitalSegment(mission).orbit;
            const radialScreenDistance = radialDistance / apogeeKm * 24;
            const tangentialScreenDistance = tangentialDistance / simulation.EARTH_RADIUS_KM * 78;
            assert.ok(radialScreenDistance > tangentialScreenDistance * 2, 'крутой финальный спуск на экране');
        } else {
            assert.ok(tangentialDistance > radialDistance * 2, `${id}: касательное возвращение`);
        }
    });
});

test('лунные маршруты показывают только исторически существовавшие орбиты', () => {
    const phaseTypes = id => simulation.earthMoonSegment(
        missions.find(mission => mission.id === id)
    ).phases.map(phase => phase.type);

    assert.ok(!phaseTypes('luna-2').includes('earth-orbit'));
    assert.ok(!phaseTypes('luna-2').includes('moon-orbit'));
    assert.ok(phaseTypes('luna-9').includes('earth-orbit'));
    assert.ok(!phaseTypes('luna-9').includes('moon-orbit'));
    assert.ok(phaseTypes('apollo-11').includes('earth-orbit'));
    assert.ok(phaseTypes('apollo-11').includes('moon-orbit'));
    assert.ok(phaseTypes('apollo-13').includes('earth-orbit'));
    assert.ok(phaseTypes('apollo-13').includes('moon-flyby'));
    assert.ok(!phaseTypes('apollo-13').includes('moon-orbit'));
    assert.ok(phaseTypes('luna-17-lunokhod-1').includes('earth-orbit'));
    assert.ok(phaseTypes('luna-17-lunokhod-1').includes('moon-orbit'));
});

test('локальные витки значительно меньше расстояния между Землёй и Луной', () => {
    assert.ok(simulation.EARTH_MOON_SCENE.earthOrbitRadius * 2 < 0.5);
    assert.ok(simulation.EARTH_MOON_SCENE.moonOrbitRadius * 2 < 0.2);
    lunarIds.forEach(id => {
        const mission = missions.find(item => item.id === id);
        for (let step = 0; step <= 100; step += 1) {
            const point = simulation.positionAtProgress(mission, step / 100);
            assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `${id}: ${step}`);
        }
    });
});

test('Луна следует эфемериде Astronomy Engine и движется во время стоянки Apollo 11', () => {
    const luna2 = missions.find(mission => mission.id === 'luna-2');
    const luna2Start = simulation.moonPositionAtProgress(luna2, 0);
    const luna2Expected = Astronomy.EclipticGeoMoon(simulation.missionDateAtProgress(luna2, 0));
    assert.ok(Math.abs(luna2Start.longitudeDeg - luna2Expected.lon) < 1e-9);
    assert.ok(Math.abs(luna2Start.latitudeDeg - luna2Expected.lat) < 1e-9);

    const apollo11 = missions.find(mission => mission.id === 'apollo-11');
    const landing = simulation.moonPositionAtProgress(apollo11, 0.58);
    const expected = Astronomy.EclipticGeoMoon(simulation.missionDateAtProgress(apollo11, 0.58));
    assert.ok(Math.abs(landing.longitudeDeg - expected.lon) < 1e-9);
    assert.ok(Math.abs(landing.latitudeDeg - expected.lat) < 1e-9);
    assert.ok(Math.abs(landing.distanceScale
        - expected.dist * Astronomy.KM_PER_AU / 384400) < 1e-9);
    assert.notDeepEqual(
        simulation.moonPositionAtProgress(apollo11, 0.58),
        simulation.moonPositionAtProgress(apollo11, 0.68),
        'во время работы Eagle поверхность вместе с Луной продолжает движение'
    );
    assert.notDeepEqual(
        simulation.moonPositionAtProgress(apollo11, 0.68),
        simulation.moonPositionAtProgress(apollo11, 0.77),
        'после взлёта движение Луны продолжается'
    );

    const lunokhod = missions.find(mission => mission.id === 'luna-17-lunokhod-1');
    assert.deepEqual(
        simulation.moonPositionAtProgress(lunokhod, 0.57),
        simulation.moonPositionAtProgress(lunokhod, 1),
        'после посадки длинная поверхностная история не рисует лишние круги Луны'
    );
});

test('американские лунные миссии стартуют с условных десяти часов', () => {
    ['apollo-11', 'apollo-13'].forEach(id => {
        const mission = missions.find(item => item.id === id);
        const phases = simulation.earthMoonSegment(mission).phases;
        assert.equal(phases[0].angleDeg, -150, `${id}: мыс Кеннеди`);
        assert.equal(phases[1].angleDeg, -121.2, `${id}: продолжение подъёма`);
        assert.equal(phases[2].earthAngleDeg, 58.8, `${id}: точка ухода к Луне`);
    });
    const soviet = simulation.earthMoonSegment(missions.find(item => item.id === 'luna-17-lunokhod-1'));
    assert.equal(soviet.phases[0].angleDeg, -55);
});

test('длительность показа определяется объёмом рассказа, а не календарной длиной миссии', () => {
    const apollo11 = missions.find(mission => mission.id === 'apollo-11');
    const apollo13 = missions.find(mission => mission.id === 'apollo-13');
    assert.ok(apollo11.simulationStory.join(' ').length > apollo13.simulationStory.join(' ').length);
    assert.ok(
        simulation.presentationDurationSeconds(apollo11)
        > simulation.presentationDurationSeconds(apollo13)
    );
});

test('стыки лунных фаз не содержат прямоугольных поворотов', () => {
    const turnAngle = (first, second) => Math.abs(Math.atan2(
        first.x * second.y - first.y * second.x,
        first.x * second.x + first.y * second.y
    ) * 180 / Math.PI);
    lunarIds.forEach(id => {
        const mission = missions.find(item => item.id === id);
        const phases = simulation.earthMoonSegment(mission).phases;
        phases.slice(1).forEach(phase => {
            if (phase.type === 'moon-surface' || phase.type === 'moon-impact') return;
            const epsilon = 0.0002;
            const before = simulation.positionAtProgress(mission, phase.startProgress - epsilon);
            const join = simulation.positionAtProgress(mission, phase.startProgress);
            const after = simulation.positionAtProgress(mission, phase.startProgress + epsilon);
            const incoming = { x: join.x - before.x, y: join.y - before.y };
            const outgoing = { x: after.x - join.x, y: after.y - join.y };
            if (Math.hypot(outgoing.x, outgoing.y) < 1e-10) return;
            const angle = turnAngle(incoming, outgoing);
            assert.ok(angle < 25, `${id}/${phase.type}: поворот ${angle.toFixed(1)}°`);
        });
    });
});

test('геометрия лунных миссий соответствует историческому типу полёта и стороне Луны', () => {
    const mission = id => missions.find(item => item.id === id);
    const phases = id => simulation.earthMoonSegment(mission(id)).phases;
    const normalizeDegrees = degrees => ((degrees % 360) + 360) % 360;
    const angularDistance = (first, second) => {
        const difference = Math.abs(normalizeDegrees(first) - normalizeDegrees(second));
        return Math.min(difference, 360 - difference);
    };
    const relativeAngleAt = (id, progress) => {
        const item = mission(id);
        const point = simulation.positionAtProgress(item, progress);
        const moon = simulation.moonPositionAtProgress(item, progress);
        return normalizeDegrees(Math.atan2(point.y - moon.y, point.x - moon.x) * 180 / Math.PI);
    };
    const earthFacingAngleAt = (id, progress) => {
        const moon = simulation.moonPositionAtProgress(mission(id), progress);
        return normalizeDegrees(Math.atan2(-moon.y, -moon.x) * 180 / Math.PI);
    };

    const luna2Transfer = phases('luna-2').find(phase => phase.type === 'translunar');
    const luna2Launch = phases('luna-2').find(phase => phase.type === 'earth-launch');
    assert.equal(luna2Launch.turns, 0);
    assert.equal(luna2Launch.radialAscent, true);
    assert.equal(luna2Transfer.departureTangent, 'radial-out');
    assert.equal(luna2Transfer.arrivalTangent, 'radial-in');
    assert.equal(luna2Transfer.moonRadius, simulation.EARTH_MOON_SCENE.moonRadius);
    const luna2BeforeInjection = simulation.positionAtProgress(mission('luna-2'), 0.0698);
    const luna2Injection = simulation.positionAtProgress(mission('luna-2'), 0.07);
    const luna2AfterInjection = simulation.positionAtProgress(mission('luna-2'), 0.0702);
    const luna2Incoming = {
        x: luna2Injection.x - luna2BeforeInjection.x,
        y: luna2Injection.y - luna2BeforeInjection.y
    };
    const luna2Outgoing = {
        x: luna2AfterInjection.x - luna2Injection.x,
        y: luna2AfterInjection.y - luna2Injection.y
    };
    assert.ok(Math.abs(Math.atan2(
        luna2Incoming.x * luna2Outgoing.y - luna2Incoming.y * luna2Outgoing.x,
        luna2Incoming.x * luna2Outgoing.x + luna2Incoming.y * luna2Outgoing.y
    ) * 180 / Math.PI) < 5, 'прямой старт Луны-2 не должен поворачивать у Земли');
    assert.ok(angularDistance(
        relativeAngleAt('luna-2', 1),
        earthFacingAngleAt('luna-2', 1)
    ) < 15, 'Луна-2 должна попадать в обращённую к Земле область');

    const luna9Phases = phases('luna-9');
    const luna9Transfer = luna9Phases.find(phase => phase.type === 'translunar');
    const luna9Descent = luna9Phases.find(phase => phase.type === 'moon-descent');
    assert.equal(luna9Transfer.arrivalTangent, 'radial-in');
    assert.equal(luna9Descent.radialDescent, true);
    assert.equal(luna9Descent.turns, 0, 'Луна-9 не должна изображать четверть лунной орбиты');
    assert.ok(angularDistance(
        relativeAngleAt('luna-9', 0.55),
        earthFacingAngleAt('luna-9', 0.55)
    ) < 90, 'Океан Бурь находится на видимой стороне');

    const apollo11Phases = phases('apollo-11');
    const apollo11Orbit = apollo11Phases.find(phase => phase.type === 'moon-orbit');
    const apollo11Return = apollo11Phases.find(phase => phase.type === 'transearth');
    assert.ok(apollo11Orbit.turns > 0, 'экранная орбита Apollo 11 должна идти по часовой стрелке — ретроградно');
    assert.ok(angularDistance(
        relativeAngleAt('apollo-11', 0.58),
        earthFacingAngleAt('apollo-11', 0.58)
    ) < 90, 'Море Спокойствия находится на видимой стороне');
    assert.ok(angularDistance(
        normalizeDegrees(apollo11Return.moonAngleDeg),
        normalizeDegrees(simulation.moonPositionAtProgress(mission('apollo-11'), 0.77).angle * 180 / Math.PI
            - simulation.moonPositionAtProgress(mission('apollo-11'), 0.42).angle * 180 / Math.PI)
    ) < 25, 'импульс возвращения должен начинаться за Луной');

    const apollo13Phases = phases('apollo-13');
    assert.ok(apollo13Phases.some(phase => phase.type === 'moon-flyby' && phase.hyperbola));
    assert.ok(!apollo13Phases.some(phase => phase.type === 'moon-orbit'));

    const luna17Orbit = phases('luna-17-lunokhod-1').find(phase => phase.type === 'moon-orbit');
    assert.equal(luna17Orbit.inclinationDeg, 141);
    assert.ok(luna17Orbit.turns > 0, 'ретроградная орбита Луны-17 показана по часовой стрелке');
    assert.ok(angularDistance(
        relativeAngleAt('luna-17-lunokhod-1', 0.57),
        earthFacingAngleAt('luna-17-lunokhod-1', 0.57)
    ) < 90, 'Море Дождей находится на видимой стороне');

    const luna17 = mission('luna-17-lunokhod-1');
    const descent = phases('luna-17-lunokhod-1').find(phase => phase.type === 'moon-descent');
    const descentStart = simulation.missionDateAtProgress(luna17, descent.startProgress);
    const descentEnd = simulation.missionDateAtProgress(luna17, descent.endProgress);
    assert.equal(descentEnd - descentStart, 350000);
    const [trail] = simulation.traveledPathSegments(luna17, descent.endProgress, 420);
    const firstDescentPoint = trail.findIndex(point => point.phase === 'moon-descent');
    const side = (a, b, point) => (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
    for (let i = firstDescentPoint - 1; i < trail.length - 1; i += 1) {
        const [a, b] = [trail[i], trail[i + 1]];
        for (let j = 0; j < i - 1; j += 1) {
            const [c, d] = [trail[j], trail[j + 1]];
            assert.ok(side(a, b, c) * side(a, b, d) >= 0 || side(c, d, a) * side(c, d, b) >= 0,
                'дуга спуска пересекает пройденную траекторию');
        }
    }
    const before = simulation.positionAtProgress(luna17, descent.startProgress - .0001);
    const joint = simulation.positionAtProgress(luna17, descent.startProgress);
    const after = simulation.positionAtProgress(luna17, descent.startProgress + .0001);
    const incoming = Math.atan2(joint.y - before.y, joint.x - before.x);
    const outgoing = Math.atan2(after.y - joint.y, after.x - joint.x);
    assert.ok(angularDistance(incoming * 180 / Math.PI, outgoing * 180 / Math.PI) < 1);
    let heading = incoming * 180 / Math.PI;
    let previous = joint;
    let previousRange = simulation.EARTH_MOON_SCENE.moonOrbitRadius;
    for (let step = 1; step <= 100; step += 1) {
        const progress = descent.startProgress + (descent.endProgress - descent.startProgress) * step / 100;
        const point = simulation.positionAtProgress(luna17, progress);
        const moon = simulation.moonPositionAtProgress(luna17, progress);
        const nextHeading = Math.atan2(point.y - previous.y, point.x - previous.x) * 180 / Math.PI;
        assert.ok(angularDistance(heading, nextHeading) < 7, 'резкий поворот на экранной дуге спуска');
        const range = Math.hypot(point.x - moon.x, point.y - moon.y);
        assert.ok(range <= previousRange + 1e-6, 'аппарат отдаляется от Луны на спуске');
        previous = point;
        previousRange = range;
        heading = nextHeading;
    }
    const descentAngles = [];
    for (let step = 0; step <= 20; step += 1) {
        const progress = descent.startProgress + (descent.endProgress - descent.startProgress) * step / 20;
        const point = simulation.positionAtProgress(luna17, progress);
        const moon = simulation.moonPositionAtProgress(luna17, progress);
        let angle = Math.atan2(point.y - moon.y, point.x - moon.x);
        if (descentAngles.length) {
            while (angle < descentAngles.at(-1) - Math.PI) angle += Math.PI * 2;
            while (angle > descentAngles.at(-1) + Math.PI) angle -= Math.PI * 2;
        }
        descentAngles.push(angle);
    }
    descentAngles.slice(1).forEach((angle, index) => {
        assert.ok(angle >= descentAngles[index] - 1e-9, 'Луна-17 не должна разворачиваться на спуске');
    });
});

test('Apollo 11 и Apollo 13 приводняются на заданной дуге от площадки 39A', () => {
    for (const [id, distanceKm] of [['apollo-11', 9164.3], ['apollo-13', 10658.8]]) {
        const mission = missions.find(item => item.id === id);
        const segment = simulation.earthMoonSegment(mission);
        const departure = simulation.positionAtProgress(mission, 0);
        const arrival = simulation.positionAtProgress(mission, 1);
        const startAngle = Math.atan2(departure.y, departure.x);
        const endAngle = Math.atan2(arrival.y, arrival.x);
        const delta = startAngle - endAngle;
        const distance = Math.atan2(Math.sin(delta), Math.cos(delta)) * simulation.EARTH_RADIUS_KM;
        assert.ok(Math.abs(distance - distanceKm) < .1, id);
        assert.ok(Math.abs(Math.hypot(arrival.x, arrival.y) - simulation.EARTH_MOON_SCENE.earthRadius) < 1e-10);
        const transfer = segment.phases.find(phase => phase.type === 'transearth');
        const joint = simulation.positionAtProgress(mission, transfer.endProgress);
        const before = simulation.positionAtProgress(mission, transfer.endProgress - .0001);
        const after = simulation.positionAtProgress(mission, transfer.endProgress + .0001);
        const incoming = Math.atan2(joint.y - before.y, joint.x - before.x);
        const outgoing = Math.atan2(after.y - joint.y, after.x - joint.x);
        assert.ok(Math.cos(incoming - outgoing) > .999, `${id}: стык возвращения и входа`);
        let lastRadius = Infinity;
        for (let step = 0; step <= 200; step += 1) {
            const progress = transfer.startProgress + (1 - transfer.startProgress) * step / 200;
            const point = simulation.positionAtProgress(mission, progress);
            const radius = Math.hypot(point.x, point.y);
            assert.ok(radius >= simulation.EARTH_MOON_SCENE.earthRadius - 1e-10, id);
            if (radius < .33 && lastRadius < .33) {
                assert.ok(radius <= lastRadius, `${id}: отдаление от Земли на финальной дуге`);
            }
            lastRadius = radius;
        }
    }
});

test('след Apollo 11 прерывается на поверхности и возобновляется с движущейся Луны', () => {
    const mission = missions.find(item => item.id === 'apollo-11');
    const atLanding = simulation.traveledPathSegments(mission, 0.58, 420);
    const onSurface = simulation.traveledPathSegments(mission, 0.64, 420);
    const afterAscent = simulation.traveledPathSegments(mission, 0.7, 420);

    assert.deepEqual(onSurface, atLanding, 'синяя линия не должна рисоваться во время стоянки');
    assert.equal(afterAscent.length, 2, 'после взлёта должен начаться новый участок следа');
    const landingPoint = atLanding[0].at(-1);
    const ascentPoint = afterAscent[1][0];
    assert.ok(
        Math.hypot(ascentPoint.x - landingPoint.x, ascentPoint.y - landingPoint.y) > 0.1,
        'разрыв должен отражать перемещение Луны между посадкой и взлётом'
    );
    const moonAtAscent = simulation.moonPositionAtProgress(mission, 0.68);
    assert.ok(Math.abs(
        Math.hypot(ascentPoint.x - moonAtAscent.x, ascentPoint.y - moonAtAscent.y)
        - simulation.EARTH_MOON_SCENE.moonRadius
    ) < 1e-9, 'новый след начинается на поверхности в новом положении Луны');
});

test('темп Apollo 13 выравнивает видимую скорость орбиты и перелёта', () => {
    const mission = missions.find(item => item.id === 'apollo-13');
    const distancesByPhase = new Map();
    for (let step = 1; step <= 200; step += 1) {
        const previousProgress = simulation.presentationProgressAtElapsed(mission, (step - 1) / 200);
        const progress = simulation.presentationProgressAtElapsed(mission, step / 200);
        const previous = simulation.positionAtProgress(mission, previousProgress);
        const current = simulation.positionAtProgress(mission, progress);
        if (previous.phase === current.phase && previous.phase !== 'earth-launch') {
            if (!distancesByPhase.has(current.phase)) distancesByPhase.set(current.phase, []);
            distancesByPhase.get(current.phase).push(Math.hypot(current.x - previous.x, current.y - previous.y));
        }
    }
    const means = [...distancesByPhase.values()].map(values => (
        values.reduce((sum, value) => sum + value, 0) / values.length
    ));
    const minimum = Math.min(...means);
    const maximum = Math.max(...means);
    assert.ok(maximum / minimum < 1.01, `разброс средней скорости фаз: ${(maximum / minimum).toFixed(3)}`);
    for (const progress of [0, 0.1, 0.5, 0.9, 1]) {
        const elapsed = simulation.elapsedFractionAtPresentationProgress(mission, progress);
        assert.ok(Math.abs(simulation.presentationProgressAtElapsed(mission, elapsed) - progress) < 1e-6);
    }
});

test('Apollo 13 проходит открытую гиперболу NASA без лунной орбиты и резких стыков', () => {
    const mission = missions.find(item => item.id === 'apollo-13');
    const segment = simulation.earthMoonSegment(mission);
    const flyby = segment.phases.find(phase => phase.type === 'moon-flyby');
    assert.equal(flyby.turns, undefined, 'свободный облёт не должен имитировать лунную орбиту');
    assert.equal(flyby.hyperbola.eccentricity, 1.4462);
    assert.equal(flyby.hyperbola.periapsisKm, 1988.8);
    assert.equal(flyby.hyperbola.inclinationDeg, 173.7);
    assert.equal(flyby.hyperbola.epoch, '1970-04-15T00:33:57Z');

    const perilune = simulation.positionAtProgress(mission, 0.65);
    const moon = simulation.moonPositionAtProgress(mission, 0.65);
    const scenePerilune = Math.hypot(perilune.x - moon.x, perilune.y - moon.y);
    const expectedScenePerilune = simulation.EARTH_MOON_SCENE.moonRadius * 1988.8 / 1737.4;
    assert.ok(Math.abs(scenePerilune - expectedScenePerilune) < 1e-9);
    const finishedTrail = simulation.traveledPathSegments(mission, 1, 420)[0];
    for (const progress of [0.625, 0.65, 0.68, 0.71, 0.85]) {
        const trail = simulation.traveledPathSegments(mission, progress, 420)[0];
        assert.deepEqual(trail.slice(0, -1), finishedTrail.slice(0, trail.length - 1),
            `пройденный след сместился на отметке ${progress}`);
        assert.deepEqual(trail.at(-1), simulation.positionAtProgress(mission, progress));
    }

    const direction = (fromProgress, toProgress) => {
        const from = simulation.positionAtProgress(mission, fromProgress);
        const to = simulation.positionAtProgress(mission, toProgress);
        return { x: to.x - from.x, y: to.y - from.y };
    };
    [0.62, 0.68].forEach(progress => {
        const epsilon = 0.0002;
        const incoming = direction(progress - epsilon, progress);
        const outgoing = direction(progress, progress + epsilon);
        const turn = Math.abs(Math.atan2(
            incoming.x * outgoing.y - incoming.y * outgoing.x,
            incoming.x * outgoing.x + incoming.y * outgoing.y
        ) * 180 / Math.PI);
        assert.ok(turn < 5, `поворот в стыке ${progress}: ${turn.toFixed(1)}°`);
    });

    const pcPlus2 = mission.events.find(event => event.id === 'pc-plus-2');
    assert.equal(pcPlus2.date, '1970-04-15T02:40:38Z');
    assert.ok(pcPlus2.simulationProgress > 0.65, 'коррекция PC+2 выполняется после перицентра');
});

test('лунная шкала времени синхронизирует ключевые фазы, не растягивая перелёт', () => {
    const apollo11 = missions.find(mission => mission.id === 'apollo-11');
    const lunokhod = missions.find(mission => mission.id === 'luna-17-lunokhod-1');
    assert.equal(simulation.missionDateAtProgress(apollo11, 0.1).toISOString(), '1969-07-16T16:16:16.000Z');
    assert.equal(simulation.missionDateAtProgress(apollo11, 0.58).toISOString(), '1969-07-20T20:17:40.000Z');
    assert.equal(simulation.missionDateAtProgress(lunokhod, 0.57).toISOString(), '1970-11-17T03:46:50.000Z');
    assert.equal(simulation.missionDateAtProgress(lunokhod, 1).toISOString(), '1971-10-04T00:00:00.000Z');
});

test('синяя траектория накапливается только за пройденной частью полёта', () => {
    const mission = missions.find(item => item.id === 'sputnik-1');
    const start = simulation.traveledPath(mission, 0);
    const middle = simulation.traveledPath(mission, 0.5);
    const finish = simulation.traveledPath(mission, 1);
    assert.deepEqual(start, []);
    assert.ok(middle.length > 2);
    assert.ok(finish.length > middle.length);
    assert.deepEqual(middle.at(-1), simulation.positionAtProgress(mission, 0.5));
    assert.deepEqual(finish.at(-1), simulation.positionAtProgress(mission, 1));
});

test('время сценария движется между реальными датами сегмента', () => {
    const mission = missions.find(item => item.id === 'vostok-1');
    const segment = simulation.orbitalSegment(mission);
    assert.equal(simulation.missionDateAtProgress(mission, 0).getTime(), Date.parse(segment.startDate));
    assert.equal(simulation.missionDateAtProgress(mission, 1).getTime(), Date.parse(segment.endDate));
    assert.match(simulation.outcomeLabel(mission.status), /успешна/i);
});

test('ключевые события появляются в заданной точке сценария', () => {
    const sputnik = missions.find(item => item.id === 'sputnik-1');
    const voskhod = missions.find(item => item.id === 'voskhod-2');
    assert.equal(simulation.currentEventAtProgress(sputnik, 0).id, 'launch');
    assert.equal(simulation.currentEventAtProgress(sputnik, 0.3).id, 'radio-end');
    assert.equal(simulation.currentEventAtProgress(sputnik, 1).id, 'mission-end');
    assert.equal(simulation.currentEventAtProgress(voskhod, 0.062).id, 'first-eva');
    assert.equal(simulation.currentEventAtProgress(voskhod, 0.08).id, 'eva-end');
});

test('Voyager воспроизводят встречи JPL, пересекают гелиопаузу и расходятся по разные стороны эклиптики', () => {
    for (const [id, bodies, boundaryDay, boundaryAu, hemisphere] of [
        ['voyager-1', ['Jupiter', 'Saturn'], '2012-08-25', 122, 1],
        ['voyager-2', ['Jupiter', 'Saturn', 'Uranus', 'Neptune'], '2018-11-05', 119, -1]
    ]) {
        const mission = missions.find(item => item.id === id);
        const segment = simulation.heliocentricTransferSegment(mission);
        assert.deepEqual(segment.encounters.map(item => item.body), bodies);
        for (const encounter of segment.encounters) {
            assert.equal(simulation.missionDateAtProgress(mission, encounter.progress).getTime(), Date.parse(encounter.date));
            const position = simulation.positionAtProgress(mission, encounter.progress);
            const planet = simulation.heliocentricBodyPosition(mission, encounter.body, encounter.progress);
            assert.ok(Math.hypot(position.x - planet.x, position.y - planet.y, position.z - planet.z) < .006);
            const diagram = simulation.flybyCloseup(mission, encounter.progress);
            assert.equal(diagram.points.length, 49);
            assert.equal(Math.round(Math.hypot(diagram.closest.x, diagram.closest.y, diagram.closest.z)
                - diagram.radiusKm), diagram.altitudeKm);
        }
        const crossing = segment.ephemeris.crossingProgress;
        assert.equal(simulation.missionDateAtProgress(mission, crossing).toISOString().slice(0, 10), boundaryDay);
        assert.equal(simulation.heliocentricKeyEvent(mission, crossing).id, 'heliopause');
        const boundary = simulation.positionAtProgress(mission, crossing);
        assert.equal(Math.round(Math.hypot(boundary.x, boundary.y, boundary.z)), boundaryAu);
        const end = simulation.positionAtProgress(mission, 1);
        assert.equal(end.phase, 'interstellar-cruise');
        assert.equal(Math.sign(end.z), hemisphere);
        assert.ok(Math.hypot(end.x, end.y, end.z) > boundaryAu);
        assert.equal(mission.endDate, null);
    }
});

test('обзор Voyager удерживает аппарат в кадре и сохраняет просвет у всех планет', () => {
    for (const id of ['voyager-1', 'voyager-2']) {
        const mission = missions.find(item => item.id === id);
        const segment = simulation.heliocentricTransferSegment(mission);
        assert.equal(simulation.missionDateAtProgress(mission, .035)
            - simulation.missionDateAtProgress(mission, 0), 86400000);
        for (let index = 0; index <= 1000; index += 1) {
            const progress = index / 1000;
            const craft = simulation.heliocentricDisplayPosition(mission, progress);
            const camera = simulation.heliocentricCameraState(mission, progress, 1.8);
            assert.ok(Math.hypot(craft.x - camera.x, craft.y - camera.y) * camera.zoom * .26 < .25);
            if (index > 0) {
                assert.ok(simulation.missionDateAtProgress(mission, progress)
                    >= simulation.missionDateAtProgress(mission, (index - 1) / 1000));
            }
        }
        for (const encounter of segment.encounters) {
            for (let step = -200; step <= 200; step += 1) {
                const progress = encounter.progress + step / 5000;
                const planet = simulation.heliocentricBodyPosition(mission, encounter.body, progress);
                const craft = simulation.heliocentricDisplayPosition(mission, progress);
                const distance = Math.hypot(craft.x - planet.x, craft.y - planet.y);
                assert.ok(distance > simulation.ephemerisDisplayPlanetRadius(mission, encounter.body, progress, 100) / 100,
                    id + ' ' + encounter.body + ' ' + progress);
            }
            const before = simulation.heliocentricDisplayPosition(mission, encounter.progress - .00001);
            const middle = simulation.heliocentricDisplayPosition(mission, encounter.progress);
            const after = simulation.heliocentricDisplayPosition(mission, encounter.progress + .00001);
            const inbound = [middle.x - before.x, middle.y - before.y];
            const outbound = [after.x - middle.x, after.y - middle.y];
            assert.ok((inbound[0] * outbound[0] + inbound[1] * outbound[1])
                / (Math.hypot(...inbound) * Math.hypot(...outbound)) > .999);
        }
    }
});

test('обе миссии Voyager держат крупный план на пролёте, а после показа доступен масштаб внутренних орбит', () => {
    const zoom = (mission, progress) => simulation.heliocentricCameraState(mission, progress).zoom;
    for (const id of ['voyager-1', 'voyager-2']) {
        const mission = missions.find(item => item.id === id);
        const { encounters } = simulation.heliocentricTransferSegment(mission);
        for (const encounter of encounters) {
            assert.equal(zoom(mission, encounter.progress - .025), 1.8);
            assert.equal(zoom(mission, encounter.progress + .025), 1.8);
        }
        const midpoint = (encounters[0].progress + encounters[1].progress) / 2;
        assert.ok(zoom(mission, midpoint) < zoom(mission, encounters[0].progress));
    }
    for (const mission of missions.filter(simulation.heliocentricTransferSegment)) {
        const progress = simulation.visualProgressAtProgress(mission, 1);
        const normal = simulation.heliocentricCameraState(mission, progress, 1000);
        const review = simulation.heliocentricCameraState(mission, progress, 1000, true);
        assert.equal(normal.zoom, normal.automaticZoom * 1.8);
        assert.ok(Math.abs(review.zoom - 8) < 1e-10);
    }
});

test('снимок Voyager 1 привязан к дате съёмки и абзацу рассказа', () => {
    const mission = missions.find(item => item.id === 'voyager-1');
    const photo = mission.events.find(item => item.id === 'pale-blue-dot');
    assert.equal(simulation.missionDateAtProgress(mission, photo.simulationProgress).toISOString(),
        '1990-02-14T00:00:00.000Z');
    assert.match(mission.simulationStory[mission.simulationStoryProgress.indexOf(photo.simulationProgress)], /14 февраля 1990/);
    assert.equal(simulation.heliocentricKeyEvent(mission, photo.simulationProgress).id, photo.id);
});
