import { expect, test } from 'vitest';

import { resolvePaths } from './endpoints.ts';

test('resolvePaths uses /api/auth and the default endpoint names without configuration', () => {
  expect(resolvePaths({})).toEqual({
    register: '/api/auth/register',
    addPasskey: '/api/auth/add-passkey',
    authenticate: '/api/auth/authenticate',
  });
});

test('resolvePaths prefixes every endpoint with a custom base path', () => {
  expect(resolvePaths({ basePath: '/auth' })).toEqual({
    register: '/auth/register',
    addPasskey: '/auth/add-passkey',
    authenticate: '/auth/authenticate',
  });
});

test('resolvePaths puts the endpoints at the root for an empty base path', () => {
  expect(resolvePaths({ basePath: '' })).toEqual({
    register: '/register',
    addPasskey: '/add-passkey',
    authenticate: '/authenticate',
  });
});

test('resolvePaths changes only the overridden endpoint', () => {
  expect(resolvePaths({ basePath: '/auth', paths: { register: '/sign-up' } })).toEqual({
    register: '/auth/sign-up',
    addPasskey: '/auth/add-passkey',
    authenticate: '/auth/authenticate',
  });
});

test.each([
  { basePath: '/', register: '/register' },
  { basePath: '/auth/', register: '/auth/register' },
  { basePath: '/auth//', register: '/auth/register' },
])(
  'resolvePaths drops the slashes at the end of the base path $basePath',
  ({ basePath, register }) => {
    expect(resolvePaths({ basePath }).register).toBe(register);
  },
);

test.each([
  { name: 'a base path without a slash', config: { basePath: 'auth' } },
  { name: 'a base path that is another host', config: { basePath: '//example.org' } },
  {
    name: 'a base path that browsers read as another host',
    config: { basePath: '/\\example.org' },
  },
  { name: 'a full URL as base path', config: { basePath: 'https://example.org/auth' } },
  {
    name: 'a path without a slash at the root',
    config: { basePath: '', paths: { authenticate: 'sign-in' } },
  },
  {
    name: 'a path that is another host',
    config: { basePath: '', paths: { addPasskey: '//example.org' } },
  },
  {
    name: 'a register path that is another host',
    config: { basePath: '', paths: { register: '//example.org' } },
  },
  {
    name: 'a path that becomes another host without its tab',
    config: { basePath: '/\t/example.org' },
  },
  { name: 'a path without a slash', config: { paths: { register: 'sign-up' } } },
  {
    name: 'a path without a slash below a base path that ends with one',
    config: { basePath: '/auth/', paths: { register: 'sign-up' } },
  },
])('resolvePaths refuses $name', ({ config }) => {
  expect(() => resolvePaths(config)).toThrow(TypeError);
});

test('resolvePaths puts an endpoint at the base path itself for an empty path', () => {
  expect(resolvePaths({ paths: { register: '' } }).register).toBe('/api/auth');
});
