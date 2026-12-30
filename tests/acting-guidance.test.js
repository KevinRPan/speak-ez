import { test } from 'node:test';
import assert from 'node:assert/strict';

import { exercises, getExercise } from '../js/data/exercises.js';
import { TRACKS, getTrack } from '../js/data/tracks.js';

const ACTING_EXERCISE_IDS = [
  'facial-expression',
  'emotion-switch',
  'character-embodiment',
  'monologue-delivery',
  'objective-playing',
];

test('acting exercises carry a job line, steps, and a sample take', () => {
  for (const id of ACTING_EXERCISE_IDS) {
    const exercise = getExercise(id);
    assert.ok(exercise, `${id} exists`);
    assert.ok(exercise.job?.length > 20, `${id} has a job line`);
    assert.ok(exercise.example?.length > 40, `${id} has a sample take`);
    assert.ok(exercise.instructions?.length >= 4, `${id} has how-to steps`);
    assert.ok(exercise.tips?.length > 20, `${id} has a tip`);
  }
});

test('acting track projects resolve and keep beginner guidance', () => {
  const track = getTrack('acting-foundations');
  assert.ok(track);
  const projects = track.levels.flatMap(level => level.projects);
  assert.equal(projects.length, 6);

  for (const project of projects) {
    const exercise = getExercise(project.exerciseId);
    assert.ok(exercise, `${project.id} exercise resolves`);
    assert.ok(project.job?.length > 20, `${project.id} has a job line`);
    assert.ok(project.objective?.length > 20, `${project.id} has an objective`);
    const example = project.example || exercise.example;
    assert.ok(example?.length > 40, `${project.id} has a sample take`);
  }

  const capstone = projects.find(p => p.id === 'full-transformation');
  assert.ok(capstone.instructions?.some(step => /beginning, a turning point, and an ending/.test(step)));
});

test('acting prompts survived the guidance rewrite', () => {
  for (const id of ['emotion-switch', 'character-embodiment', 'monologue-delivery', 'objective-playing']) {
    const exercise = getExercise(id);
    assert.ok(exercise.prompts?.length >= 6, `${id} still has prompts`);
  }
});

test('exercise and project ids stay unique', () => {
  const exerciseIds = exercises.map(e => e.id);
  assert.equal(new Set(exerciseIds).size, exerciseIds.length);

  const projectIds = TRACKS.flatMap(track => track.levels.flatMap(level => level.projects.map(p => p.id)));
  assert.equal(new Set(projectIds).size, projectIds.length);
});
