import endpointStyle from './endpoint-style.js';
import credentials from './credentials.js';
import bucketRegion from './bucket-region.js';
import putGet from './put-get.js';
import headList from './head-list.js';
import copy from './copy.js';
import presigned from './presigned.js';
import bucketAccess from './bucket-access.js';
import multipart from './multipart.js';
import cleanup from './cleanup.js';

export const tests = [
  endpointStyle,
  credentials,
  bucketRegion,
  putGet,
  headList,
  copy,
  presigned,
  bucketAccess,
  multipart,
  cleanup, // cleanup: true → always runs when objects were written
];