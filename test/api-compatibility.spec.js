'use strict';

/* eslint no-process-env: 0 */

const express = require('express');
const nock = require('nock');
const supertest = require('supertest');
const axios = require('axios');
const { URL } = require('node:url');

const bucketUrl = 'https://testbucket.s3.eu-west-1.amazonaws.com';
const legacyId = '00000000000000000000000000000000:f94397b8180bf7a4d5bda9d50f7df56a';

describe('consumer API compatibility', () => {
  let originalConfig;
  let originalNodeEnv;
  let originalPassword;
  let originalWhitelist;

  beforeEach(() => {
    jest.resetModules();
    originalConfig = process.env.NODE_CONFIG;
    originalNodeEnv = process.env.NODE_ENV;
    originalPassword = process.env.AWS_PASSWORD;
    originalWhitelist = process.env.FILE_EXTENSION_WHITELIST;
    process.env.NODE_ENV = 'test';
    delete process.env.AWS_PASSWORD;
    delete process.env.FILE_EXTENSION_WHITELIST;
    process.env.NODE_CONFIG = JSON.stringify({ aws: { password: 'atest' }, fileTypes: 'gif' });
  });

  afterEach(() => {
    nock.abortPendingRequests();
    nock.cleanAll();
    for (const [name, value] of Object.entries({
      NODE_CONFIG: originalConfig,
      NODE_ENV: originalNodeEnv,
      AWS_PASSWORD: originalPassword,
      FILE_EXTENSION_WHITELIST: originalWhitelist
    })) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  async function upload() {
    nock('http://localhost:8080').post('/scan').once().reply(200, 'Everything ok : true');
    nock(bucketUrl).put(/.*/).once().reply(200);

    return supertest(require('../app').app)
      .post('/file')
      .attach('document', 'test/fixtures/cat.gif')
      .expect('Content-Type', /json/)
      .expect(200);
  }

  it('returns a file-vault URL without an original signed URL by default', async () => {
    const response = await upload();
    expect(Object.keys(response.body)).toEqual(['url']);

    const url = new URL(response.body.url);
    expect(url.origin).toBe('http://localhost');
    expect(url.pathname).toMatch(/^\/file\/[a-f0-9]+$/);
    expect(Array.from(url.searchParams.keys()).sort()).toEqual(['date', 'id']);
    expect(url.searchParams.get('date')).toMatch(/^\d{8}T\d{6}Z$/);
    expect(url.searchParams.get('id')).toMatch(/^[a-f0-9]{32}:[a-f0-9]+$/);
  });

  it('returns both URL formats and retrieves the same file through a rewritten proxy path', async () => {
    process.env.NODE_CONFIG = JSON.stringify({
      aws: { password: 'atest' }, fileTypes: 'gif', returnOriginalSignedUrl: 'yes'
    });
    const response = await upload();
    expect(Object.keys(response.body).sort()).toEqual(['originalSignedUrl', 'url']);

    const vaultUrl = new URL(response.body.url);
    const signedUrl = new URL(response.body.originalSignedUrl);
    expect(signedUrl.origin).toBe(bucketUrl);
    expect(signedUrl.pathname).toBe(vaultUrl.pathname.replace('/file', ''));
    expect(signedUrl.searchParams.get('X-Amz-Signature')).toBeTruthy();
    expect(signedUrl.searchParams.get('X-Amz-Date')).toBe(vaultUrl.searchParams.get('date'));

    const file = Buffer.from([0x47, 0x49, 0x46, 0x00, 0xff]);
    const s3Request = nock(bucketUrl)
      .get(signedUrl.pathname)
      .query(query => Array.from(signedUrl.searchParams.entries())
        .every(([name, value]) => query[name] === value))
      .once()
      .reply(200, file, { 'Content-Type': 'image/gif' });

    const proxy = express();
    proxy.use((req, res, next) => {
      req.url = req.url.replace(/^\/vault\//, '/file/');
      next();
    });
    proxy.use(require('../app').app);
    const proxyPath = `${vaultUrl.pathname.replace('/file/', '/vault/')}${vaultUrl.search}`;
    const retrieval = await supertest(proxy).get(proxyPath).expect('Content-Type', /image\/gif/).expect(200);
    expect(retrieval.body).toEqual(file);
    expect(s3Request.isDone()).toBe(true);
  });

  it('allows a consumer to retrieve the file directly using originalSignedUrl', async () => {
    process.env.NODE_CONFIG = JSON.stringify({
      aws: { password: 'atest' }, fileTypes: 'gif', returnOriginalSignedUrl: 'yes'
    });
    const response = await upload();
    const signedUrl = new URL(response.body.originalSignedUrl);
    const request = nock(bucketUrl)
      .get(signedUrl.pathname)
      .query(query => Array.from(signedUrl.searchParams.entries())
        .every(([name, value]) => query[name] === value))
      .reply(200, 'direct file', { 'Content-Type': 'text/plain' });

    const retrieval = await axios.get(response.body.originalSignedUrl);
    expect(retrieval.data).toBe('direct file');
    expect(request.isDone()).toBe(true);
  });

  it('retrieves a previously issued legacy signature-only link', async () => {
    const request = nock(bucketUrl)
      .get('/legacy-object')
      .query({
        'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
        'X-Amz-Credential': 'test_key_id/20200101/eu-west-1/s3/aws4_request',
        'X-Amz-Date': '20200101T000000Z',
        'X-Amz-Expires': '3600',
        'X-Amz-Signature': 'legacy-signature',
        'X-Amz-SignedHeaders': 'host'
      })
      .reply(200, 'legacy file', { 'Content-Type': 'text/plain' });

    const response = await supertest(require('../app').app)
      .get('/file/legacy-object')
      .query({ date: '20200101T000000Z', id: legacyId })
      .expect('Content-Type', /text\/plain/)
      .expect(200);
    expect(response.text).toBe('legacy file');
    expect(request.isDone()).toBe(true);
  });

  it('returns a JSON server error when retrieval from storage fails', async () => {
    const request = nock(bucketUrl).get('/legacy-object').query(true).reply(404);

    await supertest(require('../app').app)
      .get('/file/legacy-object')
      .query({ date: '20200101T000000Z', id: legacyId })
      .expect('Content-Type', /json/)
      .expect(500, {});
    expect(request.isDone()).toBe(true);
  });

  it('returns the established JSON error for an upload with no document', async () => {
    const response = await supertest(require('../app').app)
      .post('/file')
      .expect('Content-Type', /json/)
      .expect(400);
    expect(response.body).toEqual({ code: 'FileNotFound' });
  });

  it('returns the established JSON error for a disallowed extension', async () => {
    const response = await supertest(require('../app').app)
      .post('/file')
      .attach('document', Buffer.from('document'), 'document.txt')
      .expect('Content-Type', /json/)
      .expect(400);
    expect(response.body).toEqual({ code: 'FileExtensionNotAllowed' });
  });

  it.each([
    { date: '20200101T000000Z' },
    { id: legacyId },
    { date: '20200101T000000Z', id: 'invalid' },
    { date: ['20200101T000000Z', '20200102T000000Z'], id: legacyId }
  ])('returns the established JSON error for an invalid retrieval query %#', async query => {
    const response = await supertest(require('../app').app)
      .get('/file/legacy-object')
      .query(query)
      .expect('Content-Type', /json/)
      .expect(400);
    expect(response.body).toEqual({ code: 'FileGetInvalidRequest' });
  });
});
