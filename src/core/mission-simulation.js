(function initMissionSimulation(root, factory) {
    'use strict';

    const isNode = typeof process !== 'undefined' && process.versions
        && Boolean(process.versions.node) && typeof module === 'object' && module.exports;
    const astronomy = isNode ? require('../../astronomy.js') : root.Astronomy;
    const api = factory(astronomy);
    if (isNode) module.exports = api;
    else root.SolarMissionSimulation = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function createMissionSimulation(Astronomy) {
    'use strict';

    const EARTH_RADIUS_KM = 6371;
    const BURN_UP_ALTITUDE_KM = 85;
    const BAIKONUR_LAUNCH_SITE = { latitudeDeg: 45 + 55 / 60, longitudeDeg: 63 + 21 / 60 };
    const EARTH_MOON_SCENE = Object.freeze({
        earthRadius: 0.17,
        moonRadius: 0.045,
        earthOrbitRadius: 0.24,
        moonOrbitRadius: 0.095
    });
    const MOON_MEAN_RADIUS_KM = 1737.4;
    const EARTH_MOON_MEAN_DISTANCE_KM = 384400;
    const J2000_UTC_MS = Date.parse('2000-01-01T12:00:00Z');
    const LUNAR_MEAN_LONGITUDE_J2000_DEG = 218.3164477;
    const LUNAR_MEAN_MOTION_DEG_PER_DAY = 13.17639648;
    const earthMoonPacingCache = new WeakMap();
    const heliocentricRouteCache = new WeakMap();
    const heliocentricTourCache = new WeakMap();
    const trackedFlybyCache = new WeakMap();
    const flybyCloseupCache = new WeakMap();
    const trackedMapCache = new WeakMap();
    const ephemerisFlybyCache = new WeakMap();
    const PLANET_RADII_KM = Object.freeze({
        Mercury: 2439.7, Venus: 6051.8, Earth: 6371, Mars: 3389.5,
        Jupiter: 71492, Saturn: 60268, Uranus: 25559, Neptune: 24764
    });
    const KEY_EVENT_TYPES = new Set([
        'departure-burn', 'course-correction', 'orbit-insertion', 'gravity-assist', 'flyby',
        'atmospheric-entry', 'landing', 'science-observation', 'loss-of-contact', 'mission-end', 'boundary-crossing'
    ]);
    const SOLAR_MU_AU3_DAY2 = 0.0002959122082855911;
    const AU_KM = 149597870.7;
    const DAY_MS = 86400000;
    const EQJ_TO_ECL = Astronomy?.Rotation_EQJ_ECL ? Astronomy.Rotation_EQJ_ECL() : null;
    const ACCURACY_LABELS = Object.freeze({
        'exact-ephemeris': 'Точная эфемерида',
        'event-reconstructed': 'Реконструкция по событиям',
        schematic: 'Учебная реконструкция',
        pending: 'Траектория не подготовлена'
    });

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

    function orbitalSegment(mission) {
        return mission?.trajectory?.segments?.find(segment => segment.model === 'elliptic-orbit') || null;
    }

    function earthMoonSegment(mission) {
        return mission?.trajectory?.segments?.find(segment => segment.model === 'earth-moon-route') || null;
    }

    function heliocentricTransferSegment(mission) {
        return mission?.trajectory?.segments?.find(segment => segment.model === 'heliocentric-transfer') || null;
    }

    function primarySegment(mission) {
        return orbitalSegment(mission) || earthMoonSegment(mission) || heliocentricTransferSegment(mission);
    }

    function presentationDurationSeconds(mission) {
        const segment = primarySegment(mission);
        if (!segment) return 0;
        const storyCharacters = [
            mission.name,
            ...(mission.simulationStory || mission.story || []),
            mission.result || ''
        ].join(' ').length;
        const readingSeconds = storyCharacters / 14;
        return Math.round(clamp(readingSeconds, 90, 180));
    }

    function missionDateAtProgress(mission, progress) {
        const segment = primarySegment(mission);
        if (!segment) return null;
        const shownProgress = clamp(progress, 0, 1);
        const timeline = Array.isArray(segment.timeline) && segment.timeline.length >= 2
            ? segment.timeline
            : [{ progress: 0, date: segment.startDate }, { progress: 1, date: segment.endDate }];
        const upperIndex = timeline.findIndex(point => point.progress >= shownProgress);
        if (upperIndex <= 0) return new Date(timeline[0].date);
        const upper = timeline[upperIndex];
        const lower = timeline[upperIndex - 1];
        const local = (shownProgress - lower.progress) / Math.max(1e-9, upper.progress - lower.progress);
        if (segment.ephemeris) {
            const slope = (a, b) => (Date.parse(b.date) - Date.parse(a.date)) / (b.progress - a.progress);
            const harmonicMean = (a, b) => 2 * a * b / (a + b);
            const speed = slope(lower, upper);
            const incoming = upperIndex > 1 ? harmonicMean(slope(timeline[upperIndex - 2], lower), speed) : speed;
            const outgoing = upperIndex < timeline.length - 1
                ? harmonicMean(speed, slope(upper, timeline[upperIndex + 1])) : speed;
            const span = upper.progress - lower.progress;
            const elapsed = local ** 2 * (3 - 2 * local) * (Date.parse(upper.date) - Date.parse(lower.date))
                + local * (1 - local) ** 2 * span * incoming
                - local ** 2 * (1 - local) * span * outgoing;
            return new Date(Date.parse(lower.date) + elapsed);
        }
        const timeFraction = upper.easeInToEvent ? local * (2 - local) : local;
        return new Date(Date.parse(lower.date) + (Date.parse(upper.date) - Date.parse(lower.date)) * timeFraction);
    }

    function orbitRadiusAtAngle(segment, angle) {
        const orbit = segment.orbit;
        const perigee = EARTH_RADIUS_KM + orbit.perigeeKm;
        const apogee = EARTH_RADIUS_KM + orbit.apogeeKm;
        const semiMajor = (perigee + apogee) / 2;
        const eccentricity = (apogee - perigee) / (apogee + perigee);
        const startAngle = (orbit.launchAngleDeg ?? orbit.phaseDeg ?? 0) * Math.PI / 180;
        const anomaly = angle - startAngle;
        return semiMajor * (1 - eccentricity * eccentricity) / (1 + eccentricity * Math.cos(anomaly));
    }

    function positionAtAngleAndRadius(segment, angle, radius, phase) {
        const orbit = segment.orbit;
        const inclination = orbit.inclinationDeg * Math.PI / 180;
        return Object.freeze({
            x: radius * Math.cos(angle),
            y: radius * Math.sin(angle) * Math.cos(inclination),
            z: radius * Math.sin(angle) * Math.sin(inclination),
            angle,
            radiusKm: radius,
            ...(phase ? { phase } : {})
        });
    }

    function orbitPositionAtAngle(segment, angle) {
        return positionAtAngleAndRadius(segment, angle, orbitRadiusAtAngle(segment, angle));
    }

    function returnProgress(mission) {
        const event = mission.events.find(item => (
            ['return', 'mission-end'].includes(item.type) && Number.isFinite(item.simulationProgress)
        ));
        return clamp(event?.simulationProgress ?? 0.88, 0.72, 0.96);
    }

    function landingOffsetAngle(landingSite, launchSite) {
        const toRadians = Math.PI / 180;
        const launchLatitude = launchSite.latitudeDeg * toRadians;
        const landingLatitude = landingSite.latitudeDeg * toRadians;
        const longitudeDelta = (landingSite.longitudeDeg - launchSite.longitudeDeg) * toRadians;
        const longitudeDifference = Math.atan2(Math.sin(longitudeDelta), Math.cos(longitudeDelta));
        const haversine = Math.sin((landingLatitude - launchLatitude) / 2) ** 2
            + Math.cos(launchLatitude) * Math.cos(landingLatitude) * Math.sin(longitudeDifference / 2) ** 2;
        // The circular map preserves arc length and uses east as its forward direction.
        return Math.sign(longitudeDifference || 1) * 2 * Math.asin(Math.sqrt(clamp(haversine, 0, 1)));
    }

    function positionAtProgress(mission, progress) {
        const segment = orbitalSegment(mission);
        if (!segment) {
            if (earthMoonSegment(mission)) return earthMoonPositionAtProgress(mission, progress);
            return heliocentricPositionAtProgress(mission, progress);
        }
        const orbit = segment.orbit;
        const shownProgress = clamp(progress, 0, 1);
        const launchEnd = clamp(orbit.launchProgress ?? 0.08, 0.02, 0.16);
        const returnStart = Math.max(launchEnd + 0.35, returnProgress(mission));
        const startAngle = (orbit.launchAngleDeg ?? orbit.phaseDeg ?? 0) * Math.PI / 180;
        const angularRate = Math.PI * 2 * orbit.displayOrbits;
        const angle = startAngle + angularRate * shownProgress;
        const orbitalRadius = orbitRadiusAtAngle(segment, angle);

        if (shownProgress <= launchEnd) {
            const ascent = shownProgress / launchEnd;
            // Taper the extra climb to zero so the final tangent is the ellipse's tangent.
            const altitudeFraction = ascent * (2 - ascent);
            const radius = EARTH_RADIUS_KM
                + (orbitalRadius - EARTH_RADIUS_KM) * altitudeFraction;
            return positionAtAngleAndRadius(segment, angle, radius, 'launch');
        }

        if (shownProgress < returnStart) {
            return positionAtAngleAndRadius(segment, angle, orbitalRadius, 'orbit');
        }

        const descent = (shownProgress - returnStart) / (1 - returnStart);
        const blend = descent * descent * (3 - 2 * descent);
        if (orbit.returnMode === 'burn-up') {
            const terminalRadius = EARTH_RADIUS_KM + BURN_UP_ALTITUDE_KM;
            const radius = orbitalRadius + (terminalRadius - orbitalRadius) * blend;
            return positionAtAngleAndRadius(segment, angle, radius, 'burn-up');
        }
        if (!orbit.landingSite) {
            const radius = EARTH_RADIUS_KM + (orbitalRadius - EARTH_RADIUS_KM) * (1 - descent);
            return positionAtAngleAndRadius(segment, angle, radius, 'return');
        }
        const offset = landingOffsetAngle(orbit.landingSite, BAIKONUR_LAUNCH_SITE);
        const landingAngle = startAngle + 2 * Math.PI * Math.round(orbit.displayOrbits - offset / (2 * Math.PI)) + offset;
        if (orbit.parachuteLanding) {
            const startDescentAngle = startAngle + angularRate * returnStart;
            const initialSlope = angularRate * (1 - returnStart);
            // Match the orbital tangent at the start, then reduce horizontal motion
            // so the final approach is mostly radial under the parachute.
            const parachuteAngle = startDescentAngle + (landingAngle - startDescentAngle) * blend
                + initialSlope * descent * (1 - descent) ** 2;
            const altitude = orbitRadiusAtAngle(segment, parachuteAngle) - EARTH_RADIUS_KM;
            const radius = EARTH_RADIUS_KM + altitude * (1 - descent ** 2);
            return positionAtAngleAndRadius(segment, parachuteAngle, radius, 'return');
        }
        const descentAngle = angle + (landingAngle - startAngle - angularRate) * blend;
        const descentOrbitRadius = orbitRadiusAtAngle(segment, descentAngle);
        const radius = EARTH_RADIUS_KM + (descentOrbitRadius - EARTH_RADIUS_KM) * (1 - blend);
        return positionAtAngleAndRadius(segment, descentAngle, radius, 'return');
    }

    function pointAround(center, radius, angle) {
        return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius, z: 0 };
    }

    function normalizedVector(vector) {
        const length = Math.hypot(vector.x, vector.y, vector.z || 0) || 1;
        return { x: vector.x / length, y: vector.y / length, z: (vector.z || 0) / length };
    }

    function heliocentricBodyPosition(mission, body, progress) {
        return heliocentricBodyAtDate(body, missionDateAtProgress(mission, progress));
    }

    function heliocentricBodyAtDate(body, date) {
        if (!Astronomy?.HelioVector || !EQJ_TO_ECL) return { x: 0, y: 0, z: 0 };
        const equatorial = Astronomy.HelioVector(Astronomy.Body[body], date);
        const ecliptic = Astronomy.RotateVector(EQJ_TO_ECL, equatorial);
        return { x: ecliptic.x, y: ecliptic.y, z: ecliptic.z };
    }

    const vectorLength = vector => Math.hypot(vector.x, vector.y, vector.z || 0);
    const vectorDot = (left, right) => left.x * right.x + left.y * right.y + (left.z || 0) * (right.z || 0);
    const vectorScale = (vector, scale) => ({ x: vector.x * scale, y: vector.y * scale, z: (vector.z || 0) * scale });
    const vectorAdd = (left, right) => ({ x: left.x + right.x, y: left.y + right.y, z: (left.z || 0) + (right.z || 0) });
    const vectorSubtract = (left, right) => ({ x: left.x - right.x, y: left.y - right.y, z: (left.z || 0) - (right.z || 0) });
    const planarCross = (left, right) => left.x * right.y - left.y * right.x;

    function heliocentricTourSolution(mission) {
        if (heliocentricTourCache.has(mission)) return heliocentricTourCache.get(mission);
        const segment = heliocentricTransferSegment(mission);
        const encounters = segment.encounters;
        const waypoints = [{ body: segment.originBody, progress: 0 }, ...encounters].map(waypoint => ({
            ...waypoint,
            date: missionDateAtProgress(mission, waypoint.progress).getTime(),
            position: heliocentricBodyPosition(mission, waypoint.body, waypoint.progress),
            velocity: bodyVelocityAtProgress(mission, waypoint.body, waypoint.progress)
        }));
        const legs = waypoints.map((from, index) => {
            const to = waypoints[index + 1];
            const days = ((to?.date ?? Date.parse(segment.endDate)) - from.date) / DAY_MS;
            const period = from.returnPeriodDays;
            // Repeat encounters are one-revolution solar orbits. A zero-revolution
            // Lambert arc between the nearly coincident points would skip the orbit.
            const recurring = period && Math.cbrt(SOLAR_MU_AU3_DAY2 * (period / (2 * Math.PI)) ** 2);
            const speed = recurring && Math.sqrt(SOLAR_MU_AU3_DAY2 * (2 / vectorLength(from.position) - 1 / recurring));
            const velocity = recurring
                ? vectorScale(normalizedVector(from.velocity), speed)
                : lambertInitialVelocity(from.position, to.position, days);
            const at = elapsed => propagateSolarState(from.position, velocity, elapsed);
            return { at, date: from.date, days };
        });
        const anchors = waypoints.map((waypoint, index) => {
            const outgoing = legs[index];
            const departureVelocity = velocityOf(outgoing.at, 0);
            if (index === 0) {
                const direction = departureDirection(segment, departureVelocity, waypoint.velocity);
                return {
                    point: vectorAdd(waypoint.position, vectorScale(direction, segment.presentationOriginOffsetAu)),
                    velocity: departureVelocity
                };
            }
            const incoming = legs[index - 1];
            const arrivalVelocity = velocityOf(incoming.at, incoming.days);
            const averageVelocity = vectorScale(vectorAdd(arrivalVelocity, departureVelocity), .5);
            const relative = vectorSubtract(averageVelocity, waypoint.velocity);
            const sunward = planarDirection(vectorScale(waypoint.position, -1));
            let normal = planarDirection({ x: -relative.y, y: relative.x });
            if ((vectorDot(normal, sunward) > 0) !== (waypoint.hemisphere === 'sunlit')) {
                normal = vectorScale(normal, -1);
            }
            const offset = (waypoint.radiusKm + waypoint.closestApproachKm) / segment.presentationKmPerAu;
            const tangent = vectorSubtract(relative, vectorScale(normal, vectorDot(relative, normal)));
            return {
                point: vectorAdd(waypoint.position, vectorScale(normal, offset)),
                velocity: vectorAdd(waypoint.velocity, tangent)
            };
        });
        const solution = legs.map((leg, index) => {
            const start = anchors[index];
            const finish = anchors[index + 1];
            return {
                ...leg,
                startWindow: waypoints[index].closestApproachKm > 10000 ? 55 : 20,
                endWindow: waypoints[index + 1]?.closestApproachKm > 10000 ? 55 : 20,
                startOffset: vectorSubtract(start.point, leg.at(0)),
                startVelocity: vectorSubtract(start.velocity, velocityOf(leg.at, 0)),
                endOffset: finish && vectorSubtract(finish.point, leg.at(leg.days)),
                endVelocity: finish && vectorSubtract(finish.velocity, velocityOf(leg.at, leg.days))
            };
        });
        heliocentricTourCache.set(mission, solution);
        return solution;
    }

    function heliocentricTourPosition(mission, progress) {
        const legs = heliocentricTourSolution(mission);
        const date = missionDateAtProgress(mission, progress).getTime();
        const leg = legs.findLast(candidate => candidate.date <= date);
        const days = (date - leg.date) / DAY_MS;
        // Match position and velocity at each encounter over a short window.
        // Outside these windows the path is the unmodified solar conic.
        const startWindow = Math.min(leg.startWindow, leg.days / 2);
        const endWindow = Math.min(leg.endWindow, leg.days / 2);
        let point = leg.at(days);
        if (days < startWindow) {
            point = vectorAdd(point, endpointOffset(leg.startOffset, leg.startVelocity, days, startWindow));
        }
        if (leg.endOffset && leg.days - days < endWindow) {
            point = vectorAdd(point, endpointOffset(leg.endOffset, vectorScale(leg.endVelocity, -1), leg.days - days, endWindow));
        }
        return point;
    }

    function endpointOffset(position, velocity, days, window) {
        const fraction = days / window;
        const weight = (1 - fraction) ** 3;
        return vectorAdd(vectorScale(position, (1 + 3 * fraction + 6 * fraction ** 2) * weight),
            vectorScale(velocity, days * (1 + 3 * fraction) * weight));
    }

    function velocityOf(positionAtDays, days) {
        const step = .001;
        return vectorScale(vectorSubtract(positionAtDays(days + step), positionAtDays(days - step)), 1 / (2 * step));
    }

    function planarDirection(vector) {
        return normalizedVector({ x: vector.x, y: vector.y, z: 0 });
    }

    function departureDirection(segment, craftVelocity, earthVelocity) {
        // Explicit vector for the recorded Viking 1 escape asymptote, in ECL J2000.
        return planarDirection(segment.earthEscapeDirection ?? vectorSubtract(craftVelocity, earthVelocity));
    }

    function trackedSolarFlyby(mission, segment) {
        if (trackedFlybyCache.has(mission)) return trackedFlybyCache.get(mission);
        const { cruiseState, departureOrbit } = segment.trackedFlyby;
        const startDate = Date.parse(segment.startDate);
        const encounterDate = missionDateAtProgress(mission, segment.encounterProgress).getTime();
        const flightDays = (encounterDate - startDate) / DAY_MS;
        const cruiseEpoch = (Date.parse(cruiseState.date) - startDate) / DAY_MS;
        const cruise = days => propagateSolarState(cruiseState.position, cruiseState.velocity, days - cruiseEpoch);
        const planet = heliocentricBodyPosition(mission, segment.targetBody, segment.encounterProgress);
        const planetVelocity = bodyVelocityAtProgress(mission, segment.targetBody, segment.encounterProgress);
        const planetTangent = planarDirection({ x: -planet.y, y: planet.x });
        const radial = planarDirection(planet);
        const planeSlope = planet.z / Math.hypot(planet.x, planet.y);
        const planetRadial = normalizedVector({ ...radial, z: planeSlope });
        // Approximate the plane of the outgoing orbit from the final ranges.
        const tiltedTangent = { ...planetTangent, z: departureOrbit.tangentSlope };
        const outgoingTangent = normalizedVector(vectorSubtract(tiltedTangent,
            vectorScale(planetRadial, vectorDot(tiltedTangent, planetRadial))));
        const meanMotion = 2 * Math.PI / departureOrbit.periodDays;
        const semiMajor = Math.cbrt(SOLAR_MU_AU3_DAY2 / meanMotion ** 2);
        const eccentricity = 1 - departureOrbit.perihelionKm / AU_KM / semiMajor;
        const perihelionDays = (Date.parse(departureOrbit.perihelionDate) - encounterDate) / DAY_MS;
        const ellipse = days => {
            const meanAnomaly = (days - perihelionDays) * meanMotion;
            let anomaly = meanAnomaly;
            for (let iteration = 0; iteration < 8; iteration += 1) {
                anomaly -= (anomaly - eccentricity * Math.sin(anomaly) - meanAnomaly)
                    / (1 - eccentricity * Math.cos(anomaly));
            }
            return {
                radius: semiMajor * (1 - eccentricity * Math.cos(anomaly)),
                angle: Math.atan2(Math.sqrt(1 - eccentricity ** 2) * Math.sin(anomaly), Math.cos(anomaly) - eccentricity)
            };
        };
        const encounterAngle = ellipse(0).angle;
        const outgoing = days => {
            const { radius, angle } = ellipse(days);
            return vectorAdd(vectorScale(planetRadial, radius * Math.cos(angle - encounterAngle)),
                vectorScale(outgoingTangent, radius * Math.sin(angle - encounterAngle)));
        };
        const inboundVelocity = velocityOf(cruise, flightDays);
        const outboundVelocity = velocityOf(outgoing, 0);
        const relativeVelocity = vectorSubtract(vectorScale(vectorAdd(inboundVelocity, outboundVelocity), .5), planetVelocity);
        let normal = planarDirection({ x: -relativeVelocity.y, y: relativeVelocity.x });
        if (vectorDot(normal, planet) > 0) normal = vectorScale(normal, -1);
        const encounterRadius = (segment.closestApproachKm + segment.targetRadiusKm) / AU_KM;
        const encounter = vectorAdd(planet, vectorScale(normal, encounterRadius));
        const encounterVelocity = vectorSubtract(vectorAdd(planetVelocity, relativeVelocity),
            vectorScale(normal, vectorDot(relativeVelocity, normal)));
        const earth = heliocentricBodyPosition(mission, segment.originBody, 0);
        const earthVelocity = bodyVelocityAtProgress(mission, segment.originBody, 0);
        const escape = departureDirection(segment, velocityOf(cruise, 0), earthVelocity);
        const start = vectorAdd(earth, vectorScale(escape, segment.presentationOriginOffsetAu));
        const startOffset = vectorSubtract(start, cruise(0));
        const incomingOffset = vectorSubtract(encounter, cruise(flightDays));
        const outgoingOffset = vectorSubtract(encounter, outgoing(0));
        const incomingTangent = vectorSubtract(inboundVelocity, encounterVelocity);
        const outgoingVelocityCorrection = vectorSubtract(encounterVelocity, outboundVelocity);
        const zero = { x: 0, y: 0, z: 0 };

        // Blend the solar conics onto the measured encounter with a shared
        // tangent. The separate close-up applies the presentation scale.
        const at = date => {
            const days = (date - encounterDate) / DAY_MS;
            if (days >= 0) {
                return vectorAdd(outgoing(days), endpointOffset(outgoingOffset, outgoingVelocityCorrection,
                    Math.min(days, 10), 10));
            }
            const elapsed = Math.max(0, days + flightDays);
            const startCorrection = endpointOffset(startOffset, zero, Math.min(elapsed, 15), 15);
            const approachCorrection = endpointOffset(incomingOffset, incomingTangent,
                Math.min(-days, 10), 10);
            return vectorAdd(cruise(elapsed), vectorAdd(startCorrection, approachCorrection));
        };
        trackedFlybyCache.set(mission, at);
        return at;
    }

    function innerPlanetDisplayRadius(body, pixelsPerAu, kmPerAu) {
        return PLANET_RADII_KM[body] / kmPerAu * pixelsPerAu;
    }

    function approachMarkerScale(distancePx, planetRadiusPx) {
        const near = Math.max(16, 8 * planetRadiusPx);
        const blend = clamp((distancePx - near) / near, 0, 1);
        const cruising = blend * blend * (3 - 2 * blend);
        const compact = Math.min(.85, planetRadiusPx * .55 / 5.5);
        return compact + (1 - compact) * cruising;
    }

    function approachAnnotation(mission, progress, position, nearMoon = false) {
        const segment = heliocentricTransferSegment(mission);
        if (segment) {
            const encounter = segment.encounters?.find(item => Math.abs(progress - item.progress) <= .025);
            if (encounter) return { body: encounter.body, label: 'Пролёт', altitudeKm: encounter.closestApproachKm };
            const body = segment.targetBody;
            if (segment.trackedFlyby && Math.abs(progress - segment.encounterProgress) <= .025) {
                return { body, label: 'Пролёт', altitudeKm: segment.closestApproachKm };
            }
            if (position.phase === 'planetary-orbit') {
                const insertion = progress < segment.encounterProgress + .018;
                return insertion ? { body, label: 'Выход на орбиту', altitudeKm: segment.closestApproachKm }
                    : { body, label: 'На орбите' };
            }
            if (position.phase === 'atmospheric-entry') return { body, label: 'Спуск в атмосфере' };
            if (position.phase === 'planetary-surface') return { body, label: 'На поверхности' };
            if (segment.arrivalMode !== 'flyby' && progress >= segment.encounterProgress - .07
                && progress < segment.encounterProgress) return { body, label: 'Сближение' };
            return null;
        }

        switch (position.phase) {
            case 'moon-flyby': return { body: 'Moon', label: 'Пролёт' };
            case 'moon-orbit': return { body: 'Moon', label: 'На орбите' };
            case 'moon-descent': return { body: 'Moon', label: 'Спуск к поверхности' };
            case 'moon-surface': return { body: 'Moon', label: 'На поверхности' };
            case 'moon-impact': return { body: 'Moon', label: 'Столкновение' };
            case 'translunar': {
                if (!nearMoon) return null;
                const impact = progress >= 1 && mission.events.some(event => event.id === 'impact');
                return { body: 'Moon', label: impact ? 'Столкновение' : 'Сближение' };
            }
            case 'earth-entry': return { body: 'Earth', label: progress < 1 ? 'Вход в атмосферу' : 'Приводнение' };
            case 'burn-up': return { body: 'Earth', label: progress < 1 ? 'Сгорание в атмосфере' : 'Спутник сгорел в атмосфере' };
            case 'return': return { body: 'Earth', label: progress < 1 ? 'Возвращение' : 'Посадка' };
            default: return null;
        }
    }

    function ephemerisPlanetRadius(body) {
        return .035 + .045 * Math.sqrt(PLANET_RADII_KM[body] / PLANET_RADII_KM.Jupiter);
    }

    function ephemerisFlybyArcs(mission, segment) {
        if (!ephemerisFlybyCache.has(mission)) {
            const sample = date => sampleEphemeris(segment.ephemeris.states, new Date(date));
            const arcs = segment.encounters.map(encounter => {
                const date = Date.parse(encounter.date);
                const startTime = date - 14 * DAY_MS;
                const endTime = date + 14 * DAY_MS;
                const duration = endTime - startTime;
                const tangent = time => vectorScale(
                    vectorSubtract(sample(time + 60000), sample(time - 60000)), duration / 120000
                );
                const arc = {
                    body: encounter.body, progress: encounter.progress,
                    startTime, endTime, start: sample(startTime), end: sample(endTime),
                    incoming: tangent(startTime), outgoing: tangent(endTime)
                };
                let clearance = Infinity;
                for (let index = 0; index <= 256; index += 1) {
                    const time = startTime + duration * index / 256;
                    const craft = pointOnFlybyArc(arc, time);
                    const planet = heliocentricBodyAtDate(arc.body, new Date(time));
                    clearance = Math.min(clearance, Math.hypot(craft.x - planet.x, craft.y - planet.y));
                }
                return { ...arc, clearance };
            });
            ephemerisFlybyCache.set(mission, arcs);
        }
        return ephemerisFlybyCache.get(mission);
    }

    function pointOnFlybyArc(arc, date) {
        const t = (date - arc.startTime) / (arc.endTime - arc.startTime);
        return vectorAdd(
            vectorAdd(vectorScale(arc.start, (1 + 2 * t) * (1 - t) ** 2),
                vectorScale(arc.incoming, t * (1 - t) ** 2)),
            vectorAdd(vectorScale(arc.end, t ** 2 * (3 - 2 * t)),
                vectorScale(arc.outgoing, t ** 2 * (t - 1)))
        );
    }

    function ephemerisDisplayPlanetRadius(mission, body, progress, pixelsPerAu) {
        const baseRadius = Math.max(1.6, Math.min(body === 'Earth' ? 8 : 12,
            ephemerisPlanetRadius(body) * pixelsPerAu));
        const segment = heliocentricTransferSegment(mission);
        const arc = ephemerisFlybyArcs(mission, segment).find(item => item.body === body);
        if (!arc) return baseRadius;
        const remaining = clamp((.09 - Math.abs(progress - arc.progress)) / .045, 0, 1);
        const weight = remaining ** 2 * (3 - 2 * remaining);
        const flybyRadius = Math.min(baseRadius, arc.clearance * pixelsPerAu * .7);
        return baseRadius + (flybyRadius - baseRadius) * weight;
    }

    function heliocentricDisplayPosition(mission, progress) {
        const segment = heliocentricTransferSegment(mission);
        const craft = positionAtProgress(mission, progress);
        if (segment?.ephemeris && progress < .015) {
            const earth = heliocentricBodyPosition(mission, segment.originBody, progress);
            const startEarth = heliocentricBodyPosition(mission, segment.originBody, 0);
            const start = segment.ephemeris.states[0];
            const direction = planarDirection(vectorSubtract({ x: start[1], y: start[2] }, startEarth));
            const offset = vectorSubtract(craft, earth);
            const gap = Math.max(0, segment.presentationOriginOffsetAu - Math.hypot(offset.x, offset.y));
            const blend = clamp(1 - progress / .015, 0, 1) ** 2;
            return { ...craft, x: craft.x + direction.x * gap * blend, y: craft.y + direction.y * gap * blend };
        }
        if (segment?.ephemeris) {
            const date = missionDateAtProgress(mission, progress).getTime();
            const arc = ephemerisFlybyArcs(mission, segment).find(item => date > item.startTime && date < item.endTime);
            if (!arc) return craft;
            return { ...craft, ...pointOnFlybyArc(arc, date) };
        }
        if (!segment?.trackedFlyby) return craft;
        if (!trackedMapCache.has(mission)) {
            const physicalRadius = (segment.closestApproachKm + segment.targetRadiusKm) / AU_KM;
            trackedMapCache.set(mission, {
                normal: planarDirection(flybyCloseup(mission, segment.encounterProgress).closest),
                date: missionDateAtProgress(mission, segment.encounterProgress).getTime(),
                physicalRadius,
                addedRadius: segment.presentationClosestApproachAu - physicalRadius
            });
        }
        const map = trackedMapCache.get(mission);
        const days = (missionDateAtProgress(mission, progress) - map.date) / DAY_MS;
        const approach = clamp(1 + days / 72, 0, 1);
        const blend = approach ** 2 * (3 - 2 * approach);
        if (blend === 0) return craft;
        const planet = heliocentricBodyPosition(mission, segment.targetBody, progress);
        const offset = vectorSubtract(craft, planet);
        const radius = Math.hypot(offset.x, offset.y);
        // Blend towards the encounter normal while scaling the range separately.
        // This keeps the schematic closest approach at the physical flyby time.
        const addedRadius = map.addedRadius * blend;
        const direction = planarDirection(vectorAdd(offset, vectorScale(map.normal, addedRadius)));
        const displayRadius = Math.hypot(radius, Math.sqrt(addedRadius * (addedRadius + 2 * map.physicalRadius)));
        return { ...craft, x: planet.x + direction.x * displayRadius, y: planet.y + direction.y * displayRadius };
    }

    function heliocentricKeyEvent(mission, progress) {
        const segment = heliocentricTransferSegment(mission);
        if (!segment) return null;
        const events = mission.events.filter(event => KEY_EVENT_TYPES.has(event.type)
            && Number.isFinite(event.simulationProgress));
        const event = events.reduce((closest, candidate) => {
            const distance = Math.abs(candidate.simulationProgress - progress);
            return distance <= .035 && (!closest
                || distance < Math.abs(closest.simulationProgress - progress)) ? candidate : closest;
        }, null);
        return event;
    }

    function flybyCloseup(mission, progress = heliocentricTransferSegment(mission)?.encounterProgress) {
        const segment = heliocentricTransferSegment(mission);
        const encounter = segment?.encounters?.find(item => item.progress === progress);
        const tracked = segment?.trackedFlyby && progress === segment.encounterProgress;
        if (!tracked && !encounter) return null;
        if (!flybyCloseupCache.has(mission)) flybyCloseupCache.set(mission, new Map());
        const cache = flybyCloseupCache.get(mission);
        if (cache.has(progress)) return cache.get(progress);
        const date = missionDateAtProgress(mission, progress).getTime();
        const points = encounter?.points
            ? encounter.points.map(([x, y, z]) => vectorScale({ x, y, z }, AU_KM))
            : tracked
            ? Array.from({ length: 49 }, (_, index) => {
                const at = date + (index - 24) * 5 * 60000;
                const equatorial = Astronomy.HelioVector(Astronomy.Body[segment.targetBody], new Date(at));
                const planet = Astronomy.RotateVector(EQJ_TO_ECL, equatorial);
                return vectorScale(vectorSubtract(trackedSolarFlyby(mission, segment)(at), planet), AU_KM);
            })
            : Array.from({ length: 49 }, (_, index) => {
                const at = progress + (index - 24) * .00025;
                return vectorScale(vectorSubtract(positionAtProgress(mission, at),
                    heliocentricBodyPosition(mission, encounter.body, at)), segment.presentationKmPerAu);
            });
        const closeup = {
            points, closest: points[24],
            radiusKm: encounter?.radiusKm ?? segment.targetRadiusKm,
            altitudeKm: encounter?.closestApproachKm ?? segment.closestApproachKm
        };
        cache.set(progress, closeup);
        return closeup;
    }

    function stumpffC(z) {
        if (z > 1e-8) return (1 - Math.cos(Math.sqrt(z))) / z;
        if (z < -1e-8) return (Math.cosh(Math.sqrt(-z)) - 1) / -z;
        return .5 - z / 24 + z * z / 720;
    }

    function stumpffS(z) {
        if (z > 1e-8) return (Math.sqrt(z) - Math.sin(Math.sqrt(z))) / Math.sqrt(z) ** 3;
        if (z < -1e-8) return (Math.sinh(Math.sqrt(-z)) - Math.sqrt(-z)) / Math.sqrt(-z) ** 3;
        return 1 / 6 - z / 120 + z * z / 5040;
    }

    function lambertInitialVelocity(start, end, durationDays) {
        const startRadius = vectorLength(start);
        const endRadius = vectorLength(end);
        const cosine = clamp(vectorDot(start, end) / (startRadius * endRadius), -1, 1);
        const crossZ = start.x * end.y - start.y * end.x;
        const sine = Math.sign(crossZ || 1) * Math.sqrt(Math.max(0, 1 - cosine * cosine));
        const parameterA = sine * Math.sqrt(startRadius * endRadius / Math.max(1e-12, 1 - cosine));
        const expectedTime = durationDays;

        const timeAt = z => {
            const c = stumpffC(z);
            const s = stumpffS(z);
            if (!(c > 0)) return null;
            const y = startRadius + endRadius + parameterA * (z * s - 1) / Math.sqrt(c);
            if (!(y > 0)) return null;
            return {
                y,
                days: ((y / c) ** 1.5 * s + parameterA * Math.sqrt(y)) / Math.sqrt(SOLAR_MU_AU3_DAY2)
            };
        };

        let lower = null;
        let upper = null;
        let previous = null;
        for (let index = 0; index <= 3200; index += 1) {
            const z = -4 * Math.PI ** 2 + 8 * Math.PI ** 2 * index / 3200;
            const sample = timeAt(z);
            if (!sample) continue;
            const difference = sample.days - expectedTime;
            if (previous && previous.difference * difference <= 0) {
                lower = previous;
                upper = { z, difference };
                break;
            }
            previous = { z, difference };
        }
        if (!lower || !upper) throw new Error('Не удалось подобрать межпланетную дугу Ламберта.');
        for (let iteration = 0; iteration < 70; iteration += 1) {
            const z = (lower.z + upper.z) / 2;
            const sample = timeAt(z);
            if (!sample) {
                lower = { z, difference: lower.difference };
                continue;
            }
            const difference = sample.days - expectedTime;
            if (lower.difference * difference <= 0) upper = { z, difference };
            else lower = { z, difference };
        }
        const solution = timeAt((lower.z + upper.z) / 2);
        const f = 1 - solution.y / startRadius;
        const g = parameterA * Math.sqrt(solution.y / SOLAR_MU_AU3_DAY2);
        return vectorScale(vectorSubtract(end, vectorScale(start, f)), 1 / g);
    }

    function propagateSolarState(position, velocity, durationDays) {
        if (Math.abs(durationDays) < 1e-10) return { ...position };
        const radius = vectorLength(position);
        const velocitySquared = vectorDot(velocity, velocity);
        const radialVelocity = vectorDot(position, velocity) / radius;
        const alpha = 2 / radius - velocitySquared / SOLAR_MU_AU3_DAY2;
        const rootMu = Math.sqrt(SOLAR_MU_AU3_DAY2);
        let anomaly = Math.abs(alpha) > 1e-8
            ? rootMu * Math.abs(alpha) * durationDays
            : rootMu * durationDays / radius;
        for (let iteration = 0; iteration < 50; iteration += 1) {
            const z = alpha * anomaly * anomaly;
            const c = stumpffC(z);
            const s = stumpffS(z);
            const value = radius * radialVelocity / rootMu * anomaly * anomaly * c
                + (1 - alpha * radius) * anomaly ** 3 * s
                + radius * anomaly - rootMu * durationDays;
            const derivative = radius * radialVelocity / rootMu * anomaly * (1 - z * s)
                + (1 - alpha * radius) * anomaly * anomaly * c + radius;
            const step = value / derivative;
            anomaly -= step;
            if (Math.abs(step) < 1e-11) break;
        }
        const z = alpha * anomaly * anomaly;
        const f = 1 - anomaly * anomaly / radius * stumpffC(z);
        const g = durationDays - anomaly ** 3 / rootMu * stumpffS(z);
        return vectorAdd(vectorScale(position, f), vectorScale(velocity, g));
    }

    function bodyVelocityAtProgress(mission, body, progress) {
        const date = missionDateAtProgress(mission, progress);
        const offsetDays = .02;
        const earlier = new Date(date.getTime() - offsetDays * 86400000);
        const later = new Date(date.getTime() + offsetDays * 86400000);
        const vectorAt = shownDate => {
            const equatorial = Astronomy.HelioVector(Astronomy.Body[body], shownDate);
            return Astronomy.RotateVector(EQJ_TO_ECL, equatorial);
        };
        return vectorScale(vectorSubtract(vectorAt(later), vectorAt(earlier)), 1 / (offsetDays * 2));
    }

    function heliocentricRouteSolution(mission) {
        if (heliocentricRouteCache.has(mission)) return heliocentricRouteCache.get(mission);
        const segment = heliocentricTransferSegment(mission);
        const departureDate = missionDateAtProgress(mission, 0);
        const encounterDate = missionDateAtProgress(mission, segment.encounterProgress);
        const durationDays = (encounterDate - departureDate) / 86400000;
        const earthCenter = heliocentricBodyPosition(mission, segment.originBody || 'Earth', 0);
        const targetCenter = heliocentricBodyPosition(mission, segment.targetBody, segment.encounterProgress);
        const sunward = planarDirection(vectorScale(targetCenter, -1));
        const encounterHemisphere = segment.encounterHemisphere || 'sunlit';
        const hemisphereDirection = encounterHemisphere === 'night'
            ? vectorScale(sunward, -1)
            : sunward;
        const earthVelocity = bodyVelocityAtProgress(mission, segment.originBody || 'Earth', 0);
        const targetVelocity = bodyVelocityAtProgress(mission, segment.targetBody, segment.encounterProgress);
        const orbitDirection = segment.targetOperation?.direction;
        const screenTangent = normalizedVector({ x: -sunward.y, y: sunward.x, z: 0 });
        const routeAtDirection = direction => {
            const arrival = vectorAdd(
                targetCenter,
                vectorScale(direction, segment.presentationClosestApproachAu)
            );
            let start = { ...earthCenter };
            let initialVelocity = lambertInitialVelocity(start, arrival, durationDays);
            for (let iteration = 0; iteration < 2; iteration += 1) {
                const direction = departureDirection(segment, initialVelocity, earthVelocity);
                start = vectorAdd(
                    earthCenter,
                    vectorScale(direction, segment.presentationOriginOffsetAu)
                );
                initialVelocity = lambertInitialVelocity(start, arrival, durationDays);
            }
            const at = days => propagateSolarState(start, initialVelocity, days);
            const arrivalVelocity = velocityOf(at, durationDays);
            const relativeVelocity = vectorSubtract(arrivalVelocity, targetVelocity);
            // With a prescribed orbit direction, select a tangent to the
            // solar arc displayed on the map before switching to the local orbit.
            const joinVelocity = orbitDirection ? arrivalVelocity : relativeVelocity;
            return {
                start, arrival, initialVelocity,
                relativeVelocity,
                radialRate: vectorDot(direction, joinVelocity),
                alongOrbit: !orbitDirection || planarCross(direction, joinVelocity) * orbitDirection > 0
            };
        };
        const routeAtAngle = angle => routeAtDirection(normalizedVector(vectorAdd(
            vectorScale(hemisphereDirection, Math.cos(angle)),
            vectorScale(screenTangent, Math.sin(angle))
        )));

        if (segment.arrivalMode === 'landing') {
            let route;
            if (segment.encounterHemisphere === 'trajectory') {
                let direction = hemisphereDirection;
                for (let iteration = 0; iteration < 4; iteration += 1) {
                    route = routeAtDirection(direction);
                    direction = planarDirection(vectorScale(route.relativeVelocity, -1));
                }
                route = routeAtDirection(direction);
            } else {
                const landingAngle = (segment.arrivalAngleDeg || 0) * Math.PI / 180;
                route = routeAtAngle(landingAngle);
            }
            const solution = Object.freeze({
                start: route.start,
                arrival: route.arrival,
                arrivalDirection: normalizedVector(vectorSubtract(route.arrival, targetCenter)),
                arrivalRelativeVelocity: route.relativeVelocity,
                initialVelocity: route.initialVelocity,
                departureDateMs: departureDate.getTime(),
                encounterDateMs: encounterDate.getTime(),
                durationDays
            });
            heliocentricRouteCache.set(mission, solution);
            return solution;
        }

        // The displayed gap is deliberately enlarged, but the encounter must
        // still be the closest point. Find a direction on the documented
        // hemisphere whose planet-relative velocity is tangent to that circle.
        const angularLimit = (segment.arrivalMode === 'orbit-landing' ? 180 : 90) * Math.PI / 180;
        const samples = [];
        for (let index = 0; index <= 34; index += 1) {
            const angle = -angularLimit + angularLimit * 2 * index / 34;
            samples.push({ angle, route: routeAtAngle(angle) });
        }
        let bracket = null;
        for (let index = 1; index < samples.length; index += 1) {
            if (samples[index - 1].route.alongOrbit && samples[index].route.alongOrbit
                && samples[index - 1].route.radialRate * samples[index].route.radialRate <= 0) {
                const candidate = [samples[index - 1], samples[index]];
                if (!bracket || Math.abs(candidate[0].angle + candidate[1].angle)
                    < Math.abs(bracket[0].angle + bracket[1].angle)) bracket = candidate;
            }
        }
        const candidates = samples.filter(sample => sample.route.alongOrbit);
        let route = (candidates.length ? candidates : samples).reduce((best, sample) => (
            Math.abs(sample.route.radialRate) < Math.abs(best.route.radialRate) ? sample : best
        )).route;
        if (bracket) {
            let [lower, upper] = bracket;
            for (let iteration = 0; iteration < 28; iteration += 1) {
                const angle = (lower.angle + upper.angle) / 2;
                const candidate = { angle, route: routeAtAngle(angle) };
                if (lower.route.radialRate * candidate.route.radialRate <= 0) upper = candidate;
                else lower = candidate;
            }
            route = routeAtAngle((lower.angle + upper.angle) / 2);
        }
        const solution = Object.freeze({
            start: route.start,
            arrival: route.arrival,
            initialVelocity: route.initialVelocity,
            arrivalRelativeVelocity: route.relativeVelocity,
            departureDateMs: departureDate.getTime(),
            encounterDateMs: encounterDate.getTime(),
            durationDays,
            arrivalDirection: normalizedVector(vectorSubtract(route.arrival, targetCenter))
        });
        heliocentricRouteCache.set(mission, solution);
        return solution;
    }

    function sampleEphemeris(states, date) {
        const seconds = date.getTime() / 1000;
        let lower = 0;
        let upper = states.length - 1;
        while (upper - lower > 1) {
            const middle = Math.floor((lower + upper) / 2);
            if (states[middle][0] <= seconds) lower = middle;
            else upper = middle;
        }
        const start = states[lower];
        const end = states[upper];
        const duration = (end[0] - start[0]) / 86400;
        const t = clamp((seconds - start[0]) / (end[0] - start[0]), 0, 1);
        // Cubic Hermite interpolation preserves the supplied position and velocity at each knot.
        const position = index => (2 * t ** 3 - 3 * t ** 2 + 1) * start[index]
            + (t ** 3 - 2 * t ** 2 + t) * start[index + 3] * duration
            + (-2 * t ** 3 + 3 * t ** 2) * end[index]
            + (t ** 3 - t ** 2) * end[index + 3] * duration;
        return { x: position(1), y: position(2), z: position(3) };
    }

    function heliocentricRawPosition(mission, progress) {
        const segment = heliocentricTransferSegment(mission);
        if (!segment) return null;
        const shownProgress = clamp(progress, 0, 1);
        if (segment.ephemeris) {
            const date = missionDateAtProgress(mission, shownProgress);
            const phase = shownProgress >= segment.ephemeris.crossingProgress
                ? 'interstellar-cruise' : 'interplanetary-cruise';
            return { ...sampleEphemeris(segment.ephemeris.states, date), phase };
        }
        if (Array.isArray(segment.encounters) && segment.encounters.length) {
            const point = heliocentricTourPosition(mission, shownProgress);
            const nearest = segment.encounters.reduce((best, encounter) => (
                Math.abs(encounter.progress - shownProgress) < Math.abs(best.progress - shownProgress)
                    ? encounter : best
            ));
            return {
                ...point,
                phase: Math.abs(nearest.progress - shownProgress) < .025
                    ? 'planetary-flyby' : 'interplanetary-cruise'
            };
        }
        const encounterProgress = segment.encounterProgress;
        const shownDateMs = missionDateAtProgress(mission, shownProgress).getTime();
        if (segment.trackedFlyby) {
            return {
                ...trackedSolarFlyby(mission, segment)(shownDateMs),
                phase: shownProgress < encounterProgress ? 'interplanetary-cruise'
                    : shownProgress <= encounterProgress + (1 - encounterProgress) * .18 ? 'planetary-flyby' : 'post-flyby'
            };
        }
        const route = heliocentricRouteSolution(mission);
        const elapsedDays = Math.max(0, (shownDateMs - route.departureDateMs) / 86400000);
        const local = (shownProgress - encounterProgress) / (1 - encounterProgress);
        const orbitOffset = targetOperationOffset(mission, shownProgress);
        if (orbitOffset) {
            const target = heliocentricBodyPosition(mission, segment.targetBody, shownProgress);
            return { ...vectorAdd(target, orbitOffset), phase: orbitOffset.phase };
        }
        if (segment.arrivalMode === 'landing' && shownProgress >= encounterProgress) {
            const target = heliocentricBodyPosition(mission, segment.targetBody, shownProgress);
            return {
                ...vectorAdd(target, vectorScale(route.arrivalDirection, segment.presentationClosestApproachAu)),
                phase: 'planetary-surface'
            };
        }
        return {
            ...propagateSolarState(route.start, route.initialVelocity, elapsedDays),
            phase: shownProgress < encounterProgress
                ? (shownProgress >= (segment.entryProgress ?? encounterProgress)
                    ? 'atmospheric-entry' : 'interplanetary-cruise')
                : local <= .18 ? 'planetary-flyby' : 'post-flyby'
        };
    }

    function targetOperationOffset(mission, progress) {
        const segment = heliocentricTransferSegment(mission);
        const operation = segment?.targetOperation;
        if (!operation || progress < segment.encounterProgress) return null;
        const encounterProgress = segment.encounterProgress;
        const shownProgress = clamp(progress, encounterProgress, 1);
        const route = heliocentricRouteSolution(mission);
        const startAngle = Math.atan2(route.arrivalDirection.y, route.arrivalDirection.x);
        const orbitEnd = Math.max(encounterProgress + 1e-6, operation.descentStartProgress);
        const landingProgress = Math.max(orbitEnd + 1e-6, operation.landingProgress);
        const naturalDirection = Math.sign(planarCross(route.arrivalDirection, route.arrivalRelativeVelocity)) || 1;
        const direction = operation.direction || naturalDirection;
        const periapsisRadiusKm = segment.targetRadiusKm + operation.periapsisKm;
        const apoapsisRadiusKm = segment.targetRadiusKm + operation.apoapsisKm;
        const orbitLocal = clamp((shownProgress - encounterProgress) / (orbitEnd - encounterProgress), 0, 1);
        const orbitAnomaly = direction * Math.PI * 2 * operation.displayTurns * orbitLocal;
        const orbitAngle = startAngle + orbitAnomaly;
        const scoutApoapsisKm = segment.targetRadiusKm + (operation.scoutApoapsisKm ?? operation.apoapsisKm);
        const currentApoapsisKm = Math.abs(orbitAnomaly) <= 2 * Math.PI ? apoapsisRadiusKm : scoutApoapsisKm;
        const orbitRadiusKm = ellipticRadius(periapsisRadiusKm, currentApoapsisKm, orbitAnomaly);
        if (shownProgress < orbitEnd) {
            return { ...pointAround({ x: 0, y: 0, z: 0 }, orbitRadiusKm / segment.presentationKmPerAu, orbitAngle),
                phase: 'planetary-orbit' };
        }
        const descentLocal = clamp((shownProgress - orbitEnd) / (landingProgress - orbitEnd), 0, 1);
        const descentStartAngle = startAngle + direction * Math.PI * 2 * operation.displayTurns;
        const descentAngle = descentStartAngle + direction * Math.PI * 2
            * (operation.descentTurns || .12) * descentLocal;
        const eased = descentLocal * descentLocal * (3 - 2 * descentLocal);
        const descentRadiusKm = orbitRadiusKm + (segment.targetRadiusKm - orbitRadiusKm) * eased;
        return {
            ...pointAround({ x: 0, y: 0, z: 0 }, descentRadiusKm / segment.presentationKmPerAu, descentAngle),
            phase: shownProgress < landingProgress ? 'atmospheric-entry' : 'planetary-surface'
        };
    }

    function heliocentricPositionAtProgress(mission, progress) {
        const point = heliocentricRawPosition(mission, progress);
        return point && Object.freeze(point);
    }

    function ellipticRadius(periapsis, apoapsis, anomaly) {
        const eccentricity = (apoapsis - periapsis) / (apoapsis + periapsis);
        return periapsis * (1 + eccentricity) / (1 + eccentricity * Math.cos(anomaly));
    }

    function secondaryOrbiterOffsetAtProgress(mission, progress) {
        const segment = heliocentricTransferSegment(mission);
        const orbiter = segment?.secondaryOrbiter;
        if (!orbiter || progress < orbiter.separationProgress
            || (!segment.freezeAfterLanding && progress > orbiter.endProgress)) return null;
        const route = heliocentricRouteSolution(mission);
        const direction = segment.targetOperation?.direction
            || Math.sign(planarCross(route.arrivalDirection, route.arrivalRelativeVelocity)) || 1;
        const angle = Math.atan2(route.arrivalDirection.y, route.arrivalDirection.x);
        const startAngle = angle + (segment.targetOperation?.displayTurns
            ?? orbiter.periapsisOffsetTurns) * 2 * Math.PI * direction;
        const periapsis = segment.targetRadiusKm + orbiter.periapsisKm;
        const apoapsis = segment.targetRadiusKm + orbiter.apoapsisKm;
        const orbitStart = orbiter.insertionProgress ?? orbiter.separationProgress;
        if (progress < orbitStart) {
            const separation = vectorSubtract(positionAtProgress(mission, orbiter.separationProgress),
                heliocentricBodyPosition(mission, segment.targetBody, orbiter.separationProgress));
            const insertion = pointAround({ x: 0, y: 0 }, periapsis / segment.presentationKmPerAu, startAngle);
            const tangent = orbitTangent(startAngle, direction);
            const distance = vectorLength(vectorSubtract(insertion, separation));
            const local = (progress - orbiter.separationProgress) / (orbitStart - orbiter.separationProgress);
            const point = cubicPoint(separation, vectorScale(separation, .78),
                vectorSubtract(insertion, vectorScale(tangent, distance * .25)), insertion, local);
            return { ...point, phase: 'orbiter-approach' };
        }
        const local = (progress - orbitStart) / (orbiter.endProgress - orbitStart);
        const anomaly = local * orbiter.displayTurns * 2 * Math.PI * direction;
        const radius = ellipticRadius(periapsis, apoapsis, anomaly) / segment.presentationKmPerAu;
        const point = pointAround({ x: 0, y: 0 }, radius, startAngle + anomaly);
        return { ...point, z: 0, phase: 'planetary-orbit' };
    }

    function secondaryOrbiterAtProgress(mission, progress) {
        const offset = secondaryOrbiterOffsetAtProgress(mission, progress);
        if (!offset) return null;
        const targetBody = heliocentricTransferSegment(mission).targetBody;
        const target = heliocentricBodyPosition(mission, targetBody, visualProgressAtProgress(mission, progress));
        return { ...vectorAdd(target, offset), phase: offset.phase };
    }

    function secondaryOrbiterTrail(mission, progress) {
        const orbiter = heliocentricTransferSegment(mission)?.secondaryOrbiter;
        // Show a separate trail when the orbiter has its own approach leg.
        if (!orbiter?.insertionProgress || progress <= orbiter.separationProgress) return [];
        const end = Math.min(progress, orbiter.endProgress);
        const start = orbiter.separationProgress;
        const count = Math.ceil((end - start) * 640);
        const samples = Array.from({ length: count }, (_, index) => start + (end - start) * index / count);
        if (orbiter.insertionProgress < end) samples.push(orbiter.insertionProgress);
        samples.sort((left, right) => left - right);
        samples.push(end);
        return samples.map(sample => secondaryOrbiterOffsetAtProgress(mission, sample));
    }

    function ephemerisCameraZoom(segment, progress, smoothstep) {
        const encounters = segment.encounters;
        const nextIndex = encounters.findIndex(encounter => encounter.progress >= progress);
        const first = encounters[0].progress;
        const last = encounters.at(-1).progress;
        const flybyZoom = 1.8;
        // Hold the close framing through the whole encounter, including the last flyby.
        const hold = .028;
        if (encounters.some(encounter => Math.abs(progress - encounter.progress) <= hold)) return flybyZoom;
        const interpolate = (from, to, phase) => from + (to - from) * smoothstep(phase);
        if (progress <= first) {
            const phase = progress / (first - hold);
            return phase <= .5 ? interpolate(2.65, .85, phase * 2)
                : interpolate(.85, flybyZoom, phase * 2 - 1);
        }
        if (nextIndex < 0) {
            const phase = (progress - last - hold) / (1 - last - hold);
            return phase < .32 ? interpolate(flybyZoom, .16, phase / .32)
                : interpolate(.16, .035, (phase - .32) / .68);
        }
        const previous = encounters[nextIndex - 1].progress;
        const next = encounters[nextIndex].progress;
        const phase = (progress - previous - hold) / (next - previous - 2 * hold);
        return phase <= .5 ? interpolate(flybyZoom, .45, phase * 2)
            : interpolate(.45, flybyZoom, phase * 2 - 1);
    }

    function heliocentricZoomLimits(automaticZoom, completed) {
        // Use an absolute ceiling in review mode so a distant final overview
        // can still zoom back to the full detail of the departure scene.
        return { min: .5, max: completed ? Math.max(1.8, 8 / automaticZoom) : 1.8 };
    }

    function heliocentricCameraState(mission, progress, manualZoom = 1, completed = false) {
        const segment = heliocentricTransferSegment(mission);
        if (!segment) return null;
        const shownProgress = clamp(progress, 0, 1);
        let craft = heliocentricDisplayPosition(mission, shownProgress);
        const earth = heliocentricBodyPosition(mission, segment.originBody || 'Earth', shownProgress);
        const smoothstep = value => {
            const normalized = clamp(value, 0, 1);
            return normalized * normalized * (3 - 2 * normalized);
        };
        const firstEncounter = segment.encounters?.[0]?.progress ?? segment.encounterProgress;
        if (segment.targetOperation && shownProgress >= firstEncounter) {
            const target = heliocentricBodyPosition(mission, segment.targetBody, shownProgress);
            const insertionOffset = targetOperationOffset(mission, firstEncounter);
            const centering = smoothstep((shownProgress - firstEncounter) / .025);
            craft = vectorAdd(target, vectorScale(insertionOffset, 1 - centering));
        }
        const followProgress = smoothstep(shownProgress / (segment.ephemeris
            ? .07 : Math.min(.27, firstEncounter * .75)));
        const zoomOut = smoothstep(shownProgress / Math.min(.36, firstEncounter));
        const zoom = segment.ephemeris ? ephemerisCameraZoom(segment, shownProgress, smoothstep)
            : 6 - zoomOut * 3;
        const limits = heliocentricZoomLimits(zoom, completed);
        return Object.freeze({
            x: earth.x + (craft.x - earth.x) * followProgress,
            y: earth.y + (craft.y - earth.y) * followProgress,
            z: earth.z + (craft.z - earth.z) * followProgress,
            automaticZoom: zoom,
            zoom: zoom * clamp(manualZoom, limits.min, limits.max),
            followProgress
        });
    }

    function visualProgressAtProgress(mission, progress) {
        const segment = heliocentricTransferSegment(mission);
        const end = segment?.freezeAfterLanding ? segment.targetOperation.landingProgress : 1;
        return clamp(progress, 0, end);
    }

    function phaseAngle(segment, phase, localProgress) {
        const start = (phase.angleDeg ?? 0) * Math.PI / 180;
        const end = start + (phase.turns ?? 0) * Math.PI * 2;
        const phaseIndex = segment.phases.indexOf(phase);
        const duration = Math.max(1e-9, phase.endProgress - phase.startProgress);
        let startSlope = end - start;
        let endSlope = end - start;
        let usesHermite = false;
        if (phase.type === 'moon-orbit') {
            const next = segment.phases[phaseIndex + 1];
            if (next?.type === 'moon-descent') {
                const nextDuration = Math.max(1e-9, next.endProgress - next.startProgress);
                const nextDelta = (next.turns ?? 0) * Math.PI * 2;
                let nextStartSlope = (phase.turns ?? 0) * Math.PI * 2 / duration * nextDuration;
                if (nextDelta !== 0 && Math.sign(nextStartSlope) === Math.sign(nextDelta)) {
                    nextStartSlope = Math.sign(nextDelta) * Math.min(
                        Math.abs(nextStartSlope),
                        Math.abs(nextDelta) * 3
                    );
                }
                endSlope = nextStartSlope / nextDuration * duration;
                usesHermite = true;
            }
        } else if (phase.type === 'moon-descent') {
            const previous = segment.phases[phaseIndex - 1];
            const previousDuration = Math.max(1e-9, previous.endProgress - previous.startProgress);
            startSlope = previous.type === 'translunar'
                ? end - start
                : (previous.turns ?? 0) * Math.PI * 2 / previousDuration * duration;
            const angleDelta = end - start;
            if (angleDelta !== 0 && Math.sign(startSlope) === Math.sign(angleDelta)) {
                startSlope = Math.sign(angleDelta) * Math.min(
                    Math.abs(startSlope),
                    Math.abs(angleDelta) * 3
                );
            }
            endSlope = 0;
            usesHermite = true;
        } else if (phase.type === 'moon-ascent') {
            const next = segment.phases[phaseIndex + 1];
            const nextDuration = Math.max(1e-9, next.endProgress - next.startProgress);
            startSlope = 0;
            endSlope = (next.turns ?? 0) * Math.PI * 2 / nextDuration * duration;
            usesHermite = true;
        }
        if (!usesHermite) {
            return start + (end - start) * localProgress;
        }
        const t = localProgress;
        const h00 = 2 * t ** 3 - 3 * t ** 2 + 1;
        const h10 = t ** 3 - 2 * t ** 2 + t;
        const h01 = -2 * t ** 3 + 3 * t ** 2;
        const h11 = t ** 3 - t ** 2;
        return h00 * start + h10 * startSlope + h01 * end + h11 * endSlope;
    }

    function moonPositionAtProgress(mission, progress) {
        const segment = earthMoonSegment(mission);
        if (!segment) return null;
        const motionProgress = Math.min(
            clamp(progress, 0, 1),
            clamp(segment.moonMotionEndProgress ?? 1, 0, 1)
        );
        const visualDateMs = missionDateAtProgress(mission, motionProgress).getTime();
        let longitudeDeg;
        let latitudeDeg = 0;
        let distanceScale = 1;
        if (Astronomy?.EclipticGeoMoon) {
            const ecliptic = Astronomy.EclipticGeoMoon(new Date(visualDateMs));
            longitudeDeg = ecliptic.lon;
            latitudeDeg = ecliptic.lat;
            const distanceKm = ecliptic.dist * (Astronomy.KM_PER_AU || 149597870.7);
            distanceScale = distanceKm / EARTH_MOON_MEAN_DISTANCE_KM;
        } else {
            const daysFromJ2000 = (visualDateMs - J2000_UTC_MS) / 86400000;
            longitudeDeg = LUNAR_MEAN_LONGITUDE_J2000_DEG
                + LUNAR_MEAN_MOTION_DEG_PER_DAY * daysFromJ2000;
        }
        const angle = longitudeDeg * Math.PI / 180;
        const latitude = latitudeDeg * Math.PI / 180;
        return Object.freeze({
            x: Math.cos(angle) * distanceScale,
            y: Math.sin(angle) * distanceScale,
            z: Math.sin(latitude) * distanceScale,
            angle,
            longitudeDeg,
            latitudeDeg,
            distanceScale
        });
    }

    function lunarReferenceAngle(mission) {
        const segment = earthMoonSegment(mission);
        const arrival = segment.phases.find(phase => phase.type === 'translunar');
        return moonPositionAtProgress(mission, arrival?.endProgress ?? 0).angle;
    }

    function normalized(vector) {
        const length = Math.hypot(vector.x, vector.y) || 1;
        return { x: vector.x / length, y: vector.y / length };
    }

    function orbitTangent(angle, direction = 1) {
        return { x: -Math.sin(angle) * direction, y: Math.cos(angle) * direction };
    }

    function cubicPoint(start, control1, control2, end, t) {
        const inverse = 1 - t;
        return {
            x: inverse ** 3 * start.x + 3 * inverse ** 2 * t * control1.x
                + 3 * inverse * t ** 2 * control2.x + t ** 3 * end.x,
            y: inverse ** 3 * start.y + 3 * inverse ** 2 * t * control1.y
                + 3 * inverse * t ** 2 * control2.y + t ** 3 * end.y,
            z: 0
        };
    }

    function lunarHyperbolaPoint(mission, phase, localProgress) {
        const hyperbola = phase.hyperbola;
        if (!hyperbola) return null;
        const shownLocal = clamp(localProgress, 0, 1);
        const limit = (hyperbola.trueAnomalyLimitDeg ?? 95) * Math.PI / 180;
        const direction = hyperbola.direction ?? 1;
        const anomaly = direction * (-limit + 2 * limit * shownLocal);
        const eccentricity = hyperbola.eccentricity;
        const periapsisSceneRadius = EARTH_MOON_SCENE.moonRadius
            * hyperbola.periapsisKm / MOON_MEAN_RADIUS_KM;
        const semiLatusRectum = periapsisSceneRadius * (1 + eccentricity);
        const radius = semiLatusRectum / (1 + eccentricity * Math.cos(anomaly));
        const progress = phase.startProgress
            + (phase.endProgress - phase.startProgress) * shownLocal;
        const moon = moonPositionAtProgress(mission, progress);
        const periapsisMoon = moonPositionAtProgress(
            mission,
            (phase.startProgress + phase.endProgress) / 2
        );
        const periapsisAngle = periapsisMoon.angle
            + (hyperbola.periapsisAngleOffsetDeg ?? 0) * Math.PI / 180;
        return pointAround(moon, radius, periapsisAngle + anomaly);
    }

    function lunarHyperbolaTangent(mission, phase, localProgress) {
        const epsilon = 1e-4;
        const lower = clamp(localProgress - epsilon, 0, 1);
        const upper = clamp(localProgress + epsilon, 0, 1);
        const start = lunarHyperbolaPoint(mission, phase, lower);
        const end = lunarHyperbolaPoint(mission, phase, upper);
        return normalized({ x: end.x - start.x, y: end.y - start.y });
    }

    function transferPoint(mission, phase, localProgress) {
        const segment = earthMoonSegment(mission);
        const outbound = phase.type === 'translunar';
        const splashdown = !outbound && segment.splashdown;
        const earthAngle = splashdown
            ? phaseAngle(segment, segment.phases[0], 0) + landingOffsetAngle(splashdown.site, splashdown.launchSite)
            : (phase.earthAngleDeg ?? 0) * Math.PI / 180;
        const moonAngle = lunarReferenceAngle(mission) + (phase.moonAngleDeg ?? 180) * Math.PI / 180;
        const earthRadius = splashdown ? EARTH_MOON_SCENE.earthRadius
            : phase.earthRadius ?? EARTH_MOON_SCENE.earthOrbitRadius;
        const moonRadius = phase.moonRadius ?? EARTH_MOON_SCENE.moonOrbitRadius;
        const earthPoint = pointAround({ x: 0, y: 0 }, earthRadius, earthAngle);
        const moonProgress = outbound ? phase.endProgress : phase.startProgress;
        const adjacentHyperbola = segment.phases.find(candidate => (
            candidate.type === 'moon-flyby'
            && candidate.hyperbola
            && (outbound
                ? candidate.startProgress === phase.endProgress
                : candidate.endProgress === phase.startProgress)
        ));
        const moonPoint = adjacentHyperbola
            ? lunarHyperbolaPoint(mission, adjacentHyperbola, outbound ? 0 : 1)
            : pointAround(moonPositionAtProgress(mission, moonProgress), moonRadius, moonAngle);
        const start = outbound ? earthPoint : moonPoint;
        const end = outbound ? moonPoint : earthPoint;
        const startAngle = outbound ? earthAngle : moonAngle;
        const endAngle = outbound ? moonAngle : earthAngle;
        const startTangent = !outbound && adjacentHyperbola
            ? lunarHyperbolaTangent(mission, adjacentHyperbola, 1)
            : outbound && phase.departureTangent === 'radial-out'
                ? normalized(earthPoint)
                : normalized(orbitTangent(startAngle, phase.departureDirection ?? 1));
        const endTangent = outbound && adjacentHyperbola
            ? lunarHyperbolaTangent(mission, adjacentHyperbola, 0)
            : outbound && phase.arrivalTangent === 'radial-in'
                ? normalized({
                    x: moonPositionAtProgress(mission, moonProgress).x - moonPoint.x,
                    y: moonPositionAtProgress(mission, moonProgress).y - moonPoint.y
                })
                : splashdown ? normalized(vectorScale(earthPoint, -1))
                    : normalized(orbitTangent(endAngle, phase.arrivalDirection ?? 1));
        const chord = Math.hypot(end.x - start.x, end.y - start.y);
        const handle = chord * (phase.handleScale ?? 0.32);
        const control1 = {
            x: start.x + startTangent.x * handle,
            y: start.y + startTangent.y * handle
        };
        const control2 = {
            x: end.x - endTangent.x * handle,
            y: end.y - endTangent.y * handle
        };
        const sampleCount = 120;
        const samples = [];
        let totalLength = 0;
        for (let index = 0; index <= sampleCount; index += 1) {
            const t = index / sampleCount;
            const point = cubicPoint(start, control1, control2, end, t);
            if (samples.length) totalLength += Math.hypot(point.x - samples.at(-1).x, point.y - samples.at(-1).y);
            samples.push({ ...point, length: totalLength });
        }
        const targetLength = totalLength * localProgress;
        const upperIndex = samples.findIndex(point => point.length >= targetLength);
        if (upperIndex <= 0) return samples[0];
        const upper = samples[upperIndex];
        const lower = samples[upperIndex - 1];
        const local = (targetLength - lower.length) / Math.max(1e-9, upper.length - lower.length);
        return {
            x: lower.x + (upper.x - lower.x) * local,
            y: lower.y + (upper.y - lower.y) * local,
            z: 0
        };
    }

    function earthMoonPositionAtProgress(mission, progress) {
        const segment = earthMoonSegment(mission);
        if (!segment) return null;
        const shownProgress = clamp(progress, 0, 1);
        const phase = segment.phases.find(item => shownProgress <= item.endProgress)
            || segment.phases.at(-1);
        const localProgress = clamp(
            (shownProgress - phase.startProgress) / Math.max(1e-9, phase.endProgress - phase.startProgress),
            0,
            1
        );
        const isLunarPhase = phase.type.startsWith('moon-');
        const angle = phaseAngle(segment, phase, localProgress) + (isLunarPhase ? lunarReferenceAngle(mission) : 0);
        if (segment.splashdown && (phase.type === 'transearth' || phase.type === 'earth-entry')) {
            const returnLeg = segment.phases.at(-2);
            // Both phases follow one curve. The entry boundary only changes
            // the phase shown on the map.
            const entryFraction = .92;
            const pathProgress = phase === returnLeg
                ? entryFraction * localProgress
                : entryFraction + (1 - entryFraction) * localProgress;
            return Object.freeze({ ...transferPoint(mission, returnLeg, pathProgress), phase: phase.type });
        }
        let point;
        if (phase.type === 'earth-launch') {
            const targetRadius = phase.radius ?? EARTH_MOON_SCENE.earthOrbitRadius;
            const eased = phase.radialAscent
                ? localProgress
                : localProgress * localProgress * (3 - 2 * localProgress);
            const radius = EARTH_MOON_SCENE.earthRadius
                + (targetRadius - EARTH_MOON_SCENE.earthRadius) * eased;
            point = pointAround({ x: 0, y: 0 }, radius, angle);
        } else if (phase.type === 'earth-orbit') {
            point = pointAround({ x: 0, y: 0 }, phase.radius ?? EARTH_MOON_SCENE.earthOrbitRadius, angle);
        } else if (phase.type === 'translunar' || phase.type === 'transearth') {
            point = transferPoint(mission, phase, localProgress);
        } else if (phase.type === 'moon-flyby' && phase.hyperbola) {
            point = lunarHyperbolaPoint(mission, phase, localProgress);
        } else if (phase.type === 'moon-orbit' || phase.type === 'moon-flyby') {
            const baseRadius = phase.radius ?? EARTH_MOON_SCENE.moonOrbitRadius;
            const flybyBulge = phase.type === 'moon-flyby'
                ? (phase.radiusBulge ?? 0) * Math.sin(Math.PI * localProgress) ** 2
                : 0;
            point = pointAround(moonPositionAtProgress(mission, shownProgress), baseRadius + flybyBulge, angle);
        } else if (phase.type === 'moon-descent') {
            const startRadius = phase.radius ?? EARTH_MOON_SCENE.moonOrbitRadius;
            const descentExponent = phase.descentExponent;
            const eased = phase.radialDescent
                ? localProgress
                : descentExponent ? localProgress ** descentExponent
                    : localProgress * localProgress * (3 - 2 * localProgress);
            const radius = startRadius + (EARTH_MOON_SCENE.moonRadius - startRadius) * eased;
            point = pointAround(moonPositionAtProgress(mission, shownProgress), radius, angle);
        } else if (phase.type === 'moon-ascent') {
            const endRadius = phase.radius ?? EARTH_MOON_SCENE.moonOrbitRadius;
            const eased = localProgress * localProgress * (3 - 2 * localProgress);
            const radius = EARTH_MOON_SCENE.moonRadius + (endRadius - EARTH_MOON_SCENE.moonRadius) * eased;
            point = pointAround(moonPositionAtProgress(mission, shownProgress), radius, angle);
        } else if (phase.type === 'earth-entry') {
            const startRadius = phase.radius ?? EARTH_MOON_SCENE.earthOrbitRadius;
            const eased = localProgress * localProgress * (3 - 2 * localProgress);
            const radius = startRadius + (EARTH_MOON_SCENE.earthRadius - startRadius) * eased;
            point = pointAround({ x: 0, y: 0 }, radius, angle);
        } else if (phase.type === 'moon-surface' || phase.type === 'moon-impact') {
            point = pointAround(moonPositionAtProgress(mission, shownProgress), EARTH_MOON_SCENE.moonRadius, angle);
        } else {
            point = { x: 0, y: 0, z: 0 };
        }
        return Object.freeze({ ...point, phase: phase.type });
    }

    function earthMoonPacingTable(mission) {
        if (earthMoonPacingCache.has(mission)) return earthMoonPacingCache.get(mission);
        const sampleCount = 900;
        const samples = [];
        const distances = [];
        let previous = earthMoonPositionAtProgress(mission, 0);
        for (let index = 1; index <= sampleCount; index += 1) {
            const progress = index / sampleCount;
            const point = earthMoonPositionAtProgress(mission, progress);
            distances.push(Math.hypot(point.x - previous.x, point.y - previous.y));
            samples.push({ progress, point });
            previous = point;
        }
        const moving = distances.filter(distance => distance > 1e-5).sort((a, b) => a - b);
        const typicalStep = moving[Math.floor(moving.length / 2)] || 1 / sampleCount;
        let total = 0;
        const table = [{ progress: 0, distance: 0 }];
        samples.forEach((sample, index) => {
            total += Math.max(distances[index], typicalStep * 0.32);
            table.push({ progress: sample.progress, distance: total });
        });
        table.forEach(point => { point.fraction = point.distance / total; });
        earthMoonPacingCache.set(mission, table);
        return table;
    }

    function interpolateTable(table, target, key, valueKey) {
        const upperIndex = table.findIndex(point => point[key] >= target);
        if (upperIndex <= 0) return table[0][valueKey];
        const upper = table[upperIndex];
        const lower = table[upperIndex - 1];
        const local = (target - lower[key]) / Math.max(1e-9, upper[key] - lower[key]);
        return lower[valueKey] + (upper[valueKey] - lower[valueKey]) * local;
    }

    function presentationProgressAtElapsed(mission, elapsedFraction) {
        if (!earthMoonSegment(mission)) return clamp(elapsedFraction, 0, 1);
        return interpolateTable(earthMoonPacingTable(mission), clamp(elapsedFraction, 0, 1), 'fraction', 'progress');
    }

    function elapsedFractionAtPresentationProgress(mission, progress) {
        if (!earthMoonSegment(mission)) return clamp(progress, 0, 1);
        return interpolateTable(earthMoonPacingTable(mission), clamp(progress, 0, 1), 'progress', 'fraction');
    }

    function orbitPath(mission, sampleCount = 160) {
        const segment = orbitalSegment(mission);
        if (!segment) return [];
        const startAngle = (segment.orbit.launchAngleDeg ?? segment.orbit.phaseDeg ?? 0) * Math.PI / 180;
        return Array.from({ length: sampleCount + 1 }, (_, index) => (
            orbitPositionAtAngle(segment, startAngle + index / sampleCount * Math.PI * 2)
        ));
    }

    function traveledPath(mission, progress, maximumSampleCount = 320) {
        if (!primarySegment(mission)) return [];
        const shownProgress = clamp(progress, 0, 1);
        if (shownProgress <= 0) return [];
        const sampleCount = Math.max(2, Math.ceil(maximumSampleCount * shownProgress));
        return Array.from({ length: sampleCount + 1 }, (_, index) => (
            positionAtProgress(mission, shownProgress * index / sampleCount)
        ));
    }

    function traveledPathSegments(mission, progress, maximumSampleCount = 320) {
        const segment = earthMoonSegment(mission);
        if (!segment) {
            const path = traveledPath(mission, progress, maximumSampleCount);
            return path.length ? [path] : [];
        }
        const shownProgress = clamp(progress, 0, 1);
        const paths = [];
        let activePath = null;
        segment.phases.forEach(phase => {
            if (phase.startProgress >= shownProgress) return;
            if (phase.type === 'moon-surface') {
                activePath = null;
                return;
            }
            const endProgress = Math.min(phase.endProgress, shownProgress);
            if (endProgress <= phase.startProgress) return;
            if (!activePath) {
                activePath = [positionAtProgress(mission, phase.startProgress)];
                paths.push(activePath);
            }
            const duration = phase.endProgress - phase.startProgress;
            const sampleCount = Math.max(
                1,
                Math.ceil(maximumSampleCount * duration)
            );
            // Earlier samples stay fixed as the phase advances. Only the
            // last point follows the spacecraft between samples.
            for (let index = 1; index < sampleCount; index += 1) {
                const sampleProgress = phase.startProgress + duration * index / sampleCount;
                if (sampleProgress >= endProgress) break;
                activePath.push(positionAtProgress(mission, sampleProgress));
            }
            activePath.push(positionAtProgress(mission, endProgress));
        });
        return paths.filter(path => path.length > 1);
    }

    function currentEvent(mission, date) {
        if (!date) return null;
        return mission.events
            .filter(event => Date.parse(event.date) <= date.getTime())
            .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
            .at(-1) || mission.events[0] || null;
    }

    function currentEventAtProgress(mission, progress) {
        if (!mission.events.length) return null;
        if (mission.events.some(event => event.date.includes('T'))) {
            return currentEvent(mission, missionDateAtProgress(mission, progress));
        }
        const timed = mission.events.filter(event => Number.isFinite(event.simulationProgress));
        if (timed.length === mission.events.length) {
            return timed.filter(event => event.simulationProgress <= progress).at(-1) || timed[0];
        }
        const index = Math.min(mission.events.length - 1, Math.floor(clamp(progress, 0, 0.999999) * mission.events.length));
        return mission.events[index];
    }

    function formatUtcDateTime(date) {
        if (!date) return '—';
        return new Intl.DateTimeFormat('ru-RU', {
            timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric',
            hour: '2-digit', minute: '2-digit'
        }).format(date).replace(' в ', ' · ') + ' UTC';
    }

    function outcomeLabel(status) {
        return ({
            success: 'Миссия успешна', 'partial-success': 'Миссия завершена с частичным успехом',
            lost: 'Аппарат потерян', 'launch-failure': 'Запуск не удался',
            catastrophe: 'Миссия завершилась катастрофой', active: 'Миссия продолжается'
        })[status] || 'Миссия завершена';
    }

    return Object.freeze({
        EARTH_RADIUS_KM, EARTH_MOON_SCENE, ACCURACY_LABELS, orbitalSegment, earthMoonSegment,
        heliocentricTransferSegment, primarySegment,
        presentationDurationSeconds, missionDateAtProgress, positionAtProgress, orbitPath, traveledPath, traveledPathSegments,
        MOON_MEAN_RADIUS_KM,
        currentEvent, currentEventAtProgress,
        moonPositionAtProgress, heliocentricBodyPosition, heliocentricCameraState, heliocentricZoomLimits, secondaryOrbiterAtProgress, flybyCloseup,
        heliocentricDisplayPosition, heliocentricKeyEvent, innerPlanetDisplayRadius, ephemerisDisplayPlanetRadius, approachMarkerScale, approachAnnotation,
        secondaryOrbiterTrail,
        targetOperationOffset, visualProgressAtProgress,
        presentationProgressAtElapsed, elapsedFractionAtPresentationProgress,
        formatUtcDateTime, outcomeLabel
    });
}));
