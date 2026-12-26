// The Cloudinary client, set up with our keys. Loaded when first used, not when
// the server starts: it takes about 85 ms on a fast PC, and the live server
// has to start from cold after every quiet spell.
let ready = null;

module.exports = function getCloudinary() {
  const { v2 } = require('cloudinary');
  if (ready !== v2) {
    v2.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
    ready = v2;
  }
  return v2;
};
