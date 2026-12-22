import { Schema } from 'effect';
import { HttpApi, OpenApi } from 'effect/http-api';
import { describe, expect, it } from 'vitest';

import { SampleApi, SampleSession } from '../test-support/sample-api.ts';
import { makePasskeyGroup } from './group.ts';

interface SchemaNode {
  readonly $ref?: string;
  readonly type?: string;
  readonly required?: ReadonlyArray<string>;
  readonly properties?: Record<string, SchemaNode>;
}

interface Operation {
  readonly security?: ReadonlyArray<Record<string, ReadonlyArray<string>>>;
  readonly responses: Record<string, unknown>;
  readonly requestBody?: {
    readonly content: Record<string, { readonly schema: SchemaNode }>;
  };
}

interface Specification {
  readonly paths: Record<string, Record<string, Operation>>;
  readonly components: { readonly schemas: Record<string, SchemaNode> };
}

const readSpecification = (specification: Specification) => {
  const operation = (method: string, path: string): Operation => {
    const found = specification.paths[path]?.[method];
    if (found === undefined) {
      throw new Error(`No operation ${method} ${path}`);
    }
    return found;
  };

  const resolve = (node: SchemaNode | undefined): SchemaNode => {
    if (node === undefined) {
      throw new Error('No schema');
    }
    if (node.$ref === undefined) {
      return node;
    }
    return resolve(specification.components.schemas[node.$ref.split('/').pop() ?? '']);
  };

  return {
    resolve,
    operation,
    statuses: (method: string, path: string): string[] =>
      Object.keys(operation(method, path).responses).sort(),
    body: (method: string, path: string): SchemaNode =>
      resolve(operation(method, path).requestBody?.content['application/json']?.schema),
  };
};

const methodsByPath = (specification: Specification): Record<string, string[]> =>
  Object.fromEntries(
    Object.entries(specification.paths).map(([path, operations]) => [
      path,
      Object.keys(operations).sort(),
    ]),
  );

const sampleSpecification = OpenApi.fromApi(SampleApi) as unknown as Specification;
const sample = readSpecification(sampleSpecification);

class SampleTeapot extends Schema.TaggedError<SampleTeapot>()(
  'SampleTeapot',
  {},
  { httpApiStatus: 418 },
) {}

class SampleLocked extends Schema.TaggedError<SampleLocked>()(
  'SampleLocked',
  {},
  { httpApiStatus: 423 },
) {}

const OtherPasskeys = makePasskeyGroup('other', SampleSession, {
  registerFinish: { challengeId: Schema.Number, response: Schema.Number, token: Schema.String },
  registerFinishSuccess: Schema.Struct({ userId: Schema.String }),
  registerFinishErrors: [SampleTeapot],
  authenticateFinishSuccess: Schema.Struct({ userId: Schema.String }),
  authenticateFinishErrors: [SampleLocked],
});

const otherSpecification = OpenApi.fromApi(
  HttpApi.make('other').add(OtherPasskeys),
) as unknown as Specification;
const other = readSpecification(otherSpecification);

const passkeyPaths = {
  '/register/options': ['post'],
  '/register': ['post'],
  '/authenticate/options': ['post'],
  '/authenticate': ['post'],
  '/passkeys/options': ['post'],
  '/passkeys': ['get', 'post'],
  '/passkeys/{credentialId}': ['delete'],
};

describe('makePasskeyGroup paths', () => {
  it('serves exactly the eight endpoints under the prefix', () => {
    expect(methodsByPath(sampleSpecification)).toStrictEqual(
      Object.fromEntries(
        Object.entries(passkeyPaths).map(([path, methods]) => [`/v1/auth${path}`, methods]),
      ),
    );
  });

  it('serves the same paths bare without a prefix', () => {
    expect(methodsByPath(otherSpecification)).toStrictEqual(passkeyPaths);
  });
});

describe('makePasskeyGroup response statuses', () => {
  it.each([
    {
      endpoint: 'registerOptions',
      method: 'post',
      path: '/register/options',
      statuses: ['200', '410'],
    },
    {
      endpoint: 'register',
      method: 'post',
      path: '/register',
      statuses: ['200', '400', '401', '409'],
    },
    {
      endpoint: 'authenticate',
      method: 'post',
      path: '/authenticate',
      statuses: ['200', '400', '401', '404'],
    },
    { endpoint: 'addOptions', method: 'post', path: '/passkeys/options', statuses: ['200', '401'] },
    { endpoint: 'add', method: 'post', path: '/passkeys', statuses: ['201', '400', '401', '409'] },
    { endpoint: 'list', method: 'get', path: '/passkeys', statuses: ['200', '401'] },
    {
      endpoint: 'remove',
      method: 'delete',
      path: '/passkeys/{credentialId}',
      statuses: ['204', '401', '404', '409'],
    },
  ])('documents the statuses of $endpoint', ({ method, path, statuses }) => {
    expect(sample.statuses(method, `/v1/auth${path}`)).toStrictEqual(statuses);
  });

  it('documents a success and no passkey failure for authenticateOptions', () => {
    const statuses = sample.statuses('post', '/v1/auth/authenticate/options');

    expect(statuses).toContain('200');
    expect(statuses).not.toContain('401');
    expect(statuses).not.toContain('404');
    expect(statuses).not.toContain('409');
    expect(statuses).not.toContain('410');
  });
});

describe('makePasskeyGroup security', () => {
  it.each([
    { method: 'post', path: '/passkeys/options' },
    { method: 'post', path: '/passkeys' },
    { method: 'get', path: '/passkeys' },
    { method: 'delete', path: '/passkeys/{credentialId}' },
  ])('protects $method $path with the host security scheme', ({ method, path }) => {
    expect(sample.operation(method, `/v1/auth${path}`).security).toStrictEqual([{ session: [] }]);
  });

  it.each([
    { method: 'post', path: '/register/options' },
    { method: 'post', path: '/register' },
    { method: 'post', path: '/authenticate/options' },
    { method: 'post', path: '/authenticate' },
  ])('leaves $method $path open', ({ method, path }) => {
    expect(sample.operation(method, `/v1/auth${path}`).security ?? []).toStrictEqual([]);
  });
});

describe('makePasskeyGroup host fields', () => {
  it('requires the host field in the registerOptions body', () => {
    expect(sample.body('post', '/v1/auth/register/options').required).toContain('username');
  });

  it('requires the host field next to the library fields in the register body', () => {
    expect(sample.body('post', '/v1/auth/register').required).toEqual(
      expect.arrayContaining(['challengeId', 'response', 'newsletter']),
    );
  });

  it('keeps the challengeId of the library over a host field with that name', () => {
    const body = other.body('post', '/register');

    expect(other.resolve(body.properties?.['challengeId']).type).toBe('string');
    expect(body.required).toEqual(expect.arrayContaining(['challengeId', 'token']));
  });

  it('keeps the response of the library over a host field with that name', () => {
    const response = other.resolve(other.body('post', '/register').properties?.['response']);

    expect(response.type).toBe('object');
    expect(Object.keys(response.properties ?? {})).toEqual(
      expect.arrayContaining(['id', 'rawId', 'type', 'response']),
    );
  });
});

describe('makePasskeyGroup host errors', () => {
  it('documents registerFinishErrors on register only', () => {
    expect(other.statuses('post', '/register')).toContain('418');
    expect(other.statuses('post', '/authenticate')).not.toContain('418');
  });

  it('documents authenticateFinishErrors on authenticate only', () => {
    expect(other.statuses('post', '/authenticate')).toContain('423');
    expect(other.statuses('post', '/register')).not.toContain('423');
  });
});
