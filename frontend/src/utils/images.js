/** Encode path segments so filenames with [ ] & spaces still load */
export const safeImageSrc = (url) => {
  if (!url || typeof url !== 'string') return url || '';
  if (url.startsWith('data:')) return url;

  try {
    if (/^https?:\/\//i.test(url)) {
      const u = new URL(url);
      u.pathname = u.pathname
        .split('/')
        .map((seg) => {
          if (!seg) return seg;
          try {
            return encodeURIComponent(decodeURIComponent(seg));
          } catch {
            return encodeURIComponent(seg);
          }
        })
        .join('/');
      return u.toString();
    }
  } catch {
    return url;
  }

  return url
    .split('/')
    .map((seg, i) => {
      if (i === 0 || !seg) return seg;
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    })
    .join('/');
};
