const { S3Client } = require('@aws-sdk/client-s3');

const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION || 'us-east-1',
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY,
    secretAccessKey: process.env.S3_SECRET_KEY,
  },
  forcePathStyle: true, // bắt buộc với MinIO
});

const BUCKETS = {
  VIDEOS: process.env.S3_BUCKET_VIDEOS || 'tiktak-videos',
  THUMBNAILS: process.env.S3_BUCKET_THUMBNAILS || 'tiktak-thumbnails',
  AUDIO: process.env.S3_BUCKET_AUDIO || 'tiktak-audio',
};

// Cloudflare R2: mỗi bucket có 1 địa chỉ công khai riêng (https://pub-xxx.r2.dev/<key>, không có tên bucket)
const BUCKET_PUBLIC_URL = {
  VIDEOS: process.env.S3_PUBLIC_URL_VIDEOS,
  THUMBNAILS: process.env.S3_PUBLIC_URL_THUMBNAILS,
  AUDIO: process.env.S3_PUBLIC_URL_AUDIO,
};

const trim = (url) => url.replace(/\/$/, '');

/** URL gốc của 1 bucket: phần đứng trước key trong URL công khai */
const bucketBaseUrl = (bucket) => {
  const name = Object.keys(BUCKETS).find((k) => BUCKETS[k] === bucket);
  if (name && BUCKET_PUBLIC_URL[name]) return trim(BUCKET_PUBLIC_URL[name]);
  return `${trim(process.env.S3_PUBLIC_URL || process.env.S3_ENDPOINT || 'http://localhost:9000')}/${bucket}`;
};

/** Bucket công khai qua địa chỉ riêng (R2) → không cần / không hỗ trợ bucket policy */
const hasOwnPublicUrl = (bucket) => Object.keys(BUCKETS).some((k) => BUCKETS[k] === bucket && BUCKET_PUBLIC_URL[k]);

const publicUrl = (bucket, key) => `${bucketBaseUrl(bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;

module.exports = { s3, BUCKETS, publicUrl, bucketBaseUrl, hasOwnPublicUrl };
