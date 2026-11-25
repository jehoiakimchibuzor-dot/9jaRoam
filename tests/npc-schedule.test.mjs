import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pedActivityFor,
  pedDwellChance,
  pedEndpointDwell,
  pedLinePool,
  pedSpeedScale,
  stationPatrolCount,
  trafficDensityScale,
  trafficSpeedScale,
  wantedReaction
} from '../src/game/systems/NpcSchedule.ts';

test('pedestrian activities follow the in-game clock and district', () => {
  assert.equal(pedActivityFor(0, 3, 'Kurmi Market'), 'rest');
  assert.equal(pedActivityFor(1, 10, 'Kurmi Market'), 'market');
  assert.equal(pedActivityFor(2, 21, 'Sabon Gari'), 'nightlife');
  assert.equal(pedActivityFor(3, 8, 'Sahara Highway'), 'commute');
  assert.equal(pedActivityFor(4, 13, 'Nassarawa GRA'), 'rest');
  assert.equal(pedActivityFor(5, 13, 'Nassarawa GRA'), 'loiter');
  // Invalid or wrapped hours never throw and stay deterministic.
  assert.equal(pedActivityFor(1, Number.NaN, 'Kurmi Market'), 'market');
  assert.equal(pedActivityFor(1, 34, 'Kurmi Market'), 'market');
});

test('schedule speeds and dwell chances stay bounded and visible by activity', () => {
  const commute = pedSpeedScale('commute', 8);
  const market = pedSpeedScale('market', 10);
  const loiter = pedSpeedScale('loiter', 13);
  const night = pedSpeedScale('nightlife', 21);
  const rest = pedSpeedScale('rest', 2);

  assert.ok(commute > 1);
  assert.ok(market < 1 && market > loiter);
  assert.ok(night > 1);
  assert.equal(rest, 0.48);
  for (const scale of [commute, market, loiter, night, rest]) {
    assert.ok(scale > 0 && scale <= 1.2);
  }

  assert.ok(pedDwellChance('loiter', 13) > pedDwellChance('market', 10));
  assert.ok(pedDwellChance('market', 10) > pedDwellChance('commute', 8));
  assert.ok(pedDwellChance('nightlife', 23) > pedDwellChance('nightlife', 21));
});

test('dialogue pools match the scheduled activity', () => {
  assert.ok(pedLinePool('market', 10).some((line) => line.includes('Kurmi')));
  assert.ok(pedLinePool('nightlife', 21).some((line) => line.includes('Sabon Gari')));
  assert.ok(pedLinePool('rest', 2).some((line) => line.includes('sleep')));
  assert.ok(pedLinePool('commute', 8).some((line) => line.includes('motor park')));
  assert.ok(pedLinePool('loiter', 13).some((line) => line.includes('No rush')));
});

test('wanted reactions scale with stars and stay bounded', () => {
  const one = wantedReaction(1);
  const three = wantedReaction(3);
  const five = wantedReaction(5);

  assert.ok(one.pedRadius < three.pedRadius && three.pedRadius < five.pedRadius);
  assert.ok(one.pedFleeSeconds < three.pedFleeSeconds);
  assert.ok(one.pedSpeed < three.pedSpeed && three.pedSpeed < five.pedSpeed);
  assert.ok(one.trafficRadius < three.trafficRadius && three.trafficRadius < five.trafficRadius);
  assert.ok(one.trafficFactor > three.trafficFactor && three.trafficFactor > five.trafficFactor);
  assert.ok(one.trafficSeconds < three.trafficSeconds);

  assert.deepEqual(wantedReaction(Number.NaN), wantedReaction(0));
  assert.deepEqual(wantedReaction(99), wantedReaction(5));
  assert.deepEqual(wantedReaction(-4), wantedReaction(0));
  assert.ok(five.pedSpeed <= 4.4);
  assert.ok(five.trafficFactor >= 0.18);
});

test('scheduled pedestrians dwell longer at their lane endpoints', () => {
  assert.ok(pedEndpointDwell('commute', 8) < pedEndpointDwell('nightlife', 21));
  assert.ok(pedEndpointDwell('nightlife', 21) < pedEndpointDwell('market', 10));
  assert.ok(pedEndpointDwell('market', 10) < pedEndpointDwell('loiter', 13));
  assert.ok(pedEndpointDwell('loiter', 13) < pedEndpointDwell('rest', 2));
  assert.ok(pedEndpointDwell('nightlife', 23) > pedEndpointDwell('nightlife', 21));
  for (const activity of ['commute', 'market', 'loiter', 'nightlife', 'rest']) {
    const dwell = pedEndpointDwell(activity, 13);
    assert.ok(Number.isFinite(dwell) && dwell > 0 && dwell <= 4.2);
  }
});

test('traffic pace follows the clock without changing cruise values', () => {
  assert.ok(trafficSpeedScale(10, 'Kurmi Market') < 1);
  assert.ok(trafficSpeedScale(3, 'Kurmi Market') > 1);
  assert.ok(trafficSpeedScale(3, 'Sahara Highway') > trafficSpeedScale(13, 'Sahara Highway'));
  assert.ok(trafficSpeedScale(8, 'Nassarawa GRA') < 1);
  assert.equal(trafficSpeedScale(13, 'Nassarawa GRA'), 1);
  assert.equal(trafficSpeedScale(Number.NaN, 'Kano Municipal'), 1);
  for (const hour of [0, 8, 13, 18, 23]) {
    for (const district of ['Kurmi Market', 'Sahara Highway', 'Nassarawa GRA', '']) {
      const scale = trafficSpeedScale(hour, district);
      assert.ok(scale >= 0.82 && scale <= 1.08);
    }
  }
});

test('traffic density thins after rush hour and late at night', () => {
  assert.equal(trafficDensityScale(18), 1);
  assert.equal(trafficDensityScale(8), 1);
  assert.equal(trafficDensityScale(13), 0.86);
  assert.equal(trafficDensityScale(20), 0.8);
  assert.equal(trafficDensityScale(3), 0.55);
  assert.equal(trafficDensityScale(23), 0.55);
  assert.equal(trafficDensityScale(Number.NaN), 0.86);
  for (const hour of [0, 5, 8, 13, 18, 20, 23]) {
    const scale = trafficDensityScale(hour);
    assert.ok(scale >= 0.55 && scale <= 1);
  }
});

test('station patrols double on the day shift and thin out at night', () => {
  assert.equal(stationPatrolCount(10), 2);
  assert.equal(stationPatrolCount(6.9), 1);
  assert.equal(stationPatrolCount(7), 2);
  assert.equal(stationPatrolCount(17.9), 2);
  assert.equal(stationPatrolCount(18), 1);
  assert.equal(stationPatrolCount(22), 1);
  assert.equal(stationPatrolCount(3), 1);
  assert.equal(stationPatrolCount(34), 2);
  assert.equal(stationPatrolCount(Number.NaN), 2);
  for (const hour of [0, 5, 7, 13, 18, 23]) {
    const count = stationPatrolCount(hour);
    assert.ok(count >= 1 && count <= 2);
  }
});
