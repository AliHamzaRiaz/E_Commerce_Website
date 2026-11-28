const fs = require('fs/promises');
const path = require('path');
const pool = require('./db');

// Utility to save Base64 images to files
const saveBase64Image = async (base64Data, productId, pathKey = '') => {
  if (!base64Data || typeof base64Data !== 'string' || !base64Data.startsWith('data:image/')) {
    return { converted: false, value: base64Data }; // Already a path or invalid, return as is
  }

  // Create uploads directory if it doesn't exist
  const uploadsDir = path.join(__dirname, '..', '..', 'uploads', 'products');
  await fs.mkdir(uploadsDir, { recursive: true });

  // Extract file extension from base64 data
  const matches = base64Data.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
  if (!matches || matches.length !== 3) {
    return { converted: false, value: base64Data };
  }

  const mimeType = matches[1];
  const data = matches[2];
  let extension = 'png';
  if (mimeType === 'image/jpeg') extension = 'jpg';
  else if (mimeType === 'image/png') extension = 'png';
  else if (mimeType === 'image/gif') extension = 'gif';
  else if (mimeType === 'image/webp') extension = 'webp';

  // Keep filenames URL-safe (no [ ] spaces) so images load on all browsers
  const safeKey = String(pathKey || 'img')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'img';
  const fileName = `${productId}-${safeKey}-${Date.now()}.${extension}`;
  const filePath = path.join(uploadsDir, fileName);
  await fs.writeFile(filePath, Buffer.from(data, 'base64'));

  // Return relative path for storage in DB
  return { converted: true, value: `/uploads/products/${fileName}` };
};

// Recursive function to process any value
const processValueRecursively = async (value, productId, currentPath = '') => {
  if (Array.isArray(value)) {
    const results = await Promise.all(
      value.map((item, index) => 
        processValueRecursively(item, productId, `${currentPath}[${index}]`)
      )
    );
    return {
      convertedCount: results.reduce((sum, res) => sum + res.convertedCount, 0),
      value: results.map(res => res.value)
    };
  } else if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    const processedObj = {};
    let totalConverted = 0;
    for (const key of keys) {
      const result = await processValueRecursively(
        value[key], 
        productId, 
        currentPath ? `${currentPath}.${key}` : key
      );
      processedObj[key] = result.value;
      totalConverted += result.convertedCount;
    }
    return { convertedCount: totalConverted, value: processedObj };
  } else {
    const result = await saveBase64Image(value, productId, currentPath);
    return { convertedCount: result.converted ? 1 : 0, value: result.value };
  }
};

// Process all images in a product (main image and colorImages)
const processProductImages = async (product, productId) => {
  const processed = { ...product };
  let totalConverted = 0;

  // Process main image
  if (processed.image) {
    const result = await saveBase64Image(processed.image, productId, 'main');
    if (result.converted) {
      totalConverted++;
      processed.image = result.value;
    }
  }

  // Process colorImages recursively
  if (processed.colorImages) {
    const result = await processValueRecursively(processed.colorImages, productId, 'colorImages');
    totalConverted += result.convertedCount;
    processed.colorImages = result.value;
  }

  // Also process variations just in case there are images there
  if (processed.variations) {
    const result = await processValueRecursively(processed.variations, productId, 'variations');
    totalConverted += result.convertedCount;
    processed.variations = result.value;
  }

  console.log(`Processed ${totalConverted} images for product ${productId}`);
  return processed;
};

const LEGACY_PRODUCTS_JSON = path.join(__dirname, '..', 'data', 'products.json');

const getPool = () => {
  return pool;
};

const jsonbToStringArray = (value) => {
  if (Array.isArray(value)) return value.map(String);
  if (value && typeof value === 'object') return Object.values(value).map(String);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
};

const rowToProduct = (row) => {
  if (!row) return null;
  
  let colorImages = {};
  const rawColorImages = row.color_images || row.color_Images || row.COLOR_IMAGES || row.colorimages;
  
  if (rawColorImages) {
    try {
      colorImages = typeof rawColorImages === 'string' ? JSON.parse(rawColorImages) : rawColorImages;
    } catch (e) {
      console.error('Error parsing color_images for product', row.id, e);
    }
  }

  let variations = {};
  const rawVariations = row.variations || row.VARIATIONS;
  if (rawVariations) {
    try {
      variations = typeof rawVariations === 'string' ? JSON.parse(rawVariations) : rawVariations;
    } catch (e) {
      console.error('Error parsing variations for product', row.id, e);
    }
  }

  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    price: Number(row.price),
    originalPrice: Number(row.original_price),
    discount: row.discount || '',
    category: row.category || 'Other',
    colors: jsonbToStringArray(row.colors),
    sizes: jsonbToStringArray(row.sizes),
    image: row.image || '',
    available: row.available === true || row.available === 'true' || row.available === 1 || row.available === null || row.available === undefined,
    stock: Number(row.stock || 0),
    colorImages: colorImages || {},
    variations: variations || {},
    type: row.type || '',
    backend_update_timestamp: Date.now(),
  };
};

const initProductsTable = async () => {
  const p = getPool();
  await p.query(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price DOUBLE PRECISION NOT NULL DEFAULT 0,
      original_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      discount TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Other',
      colors JSONB NOT NULL DEFAULT '[]'::jsonb,
      sizes JSONB NOT NULL DEFAULT '[]'::jsonb,
      image TEXT NOT NULL DEFAULT '',
      available BOOLEAN NOT NULL DEFAULT true,
      stock INTEGER NOT NULL DEFAULT 0,
      color_images JSONB NOT NULL DEFAULT '{}'::jsonb,
      variations JSONB NOT NULL DEFAULT '{}'::jsonb,
      type TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  // Ensure color_images, variations, and type columns exist if table already exists
  try {
    await p.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS color_images JSONB NOT NULL DEFAULT '{}'::jsonb;`);
    await p.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS variations JSONB NOT NULL DEFAULT '{}'::jsonb;`);
    await p.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS type TEXT;`);
  } catch (e) {
    console.error("Error adding extra columns:", e.message);
  }
  await p.query(`CREATE INDEX IF NOT EXISTS idx_products_category_lower ON products (lower(category));`);
};

const loadLegacyJsonProducts = async () => {
  try {
    const raw = await fs.readFile(LEGACY_PRODUCTS_JSON, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data) && data.length > 0 ? data : null;
  } catch {
    return null;
  }
};

const seedIfEmpty = async (fallbackProducts = []) => {
  const p = getPool();
  const { rows } = await p.query('SELECT COUNT(*)::int AS c FROM products');
  if (rows[0].c > 0) return;

  const fromFile = await loadLegacyJsonProducts();
  // Prefer products.json (real catalog). Never invent demo rows unless explicitly passed.
  const toInsert =
    fromFile && fromFile.length
      ? fromFile
      : Array.isArray(fallbackProducts)
        ? fallbackProducts
        : [];
  if (!toInsert.length) {
    console.log('[seedIfEmpty] DB empty and no products.json — leaving catalog empty for admin');
    return;
  }

  const client = await p.connect();
  try {
    await client.query('BEGIN');
    for (const prod of toInsert) {
      const id = String(prod.id);
      await client.query(
        `INSERT INTO products (id, name, description, price, original_price, discount, category, colors, sizes, image, available, stock, color_images)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13::jsonb)`,
        [
          id,
          prod.name,
          prod.description || '',
          Number(prod.price || 0),
          Number(prod.originalPrice ?? prod.price ?? 0),
          prod.discount || '',
          prod.category || 'Other',
          JSON.stringify(Array.isArray(prod.colors) ? prod.colors : []),
          JSON.stringify(Array.isArray(prod.sizes) ? prod.sizes : []),
          prod.image || '',
          prod.available !== false,
          Number.isFinite(Number(prod.stock)) ? Number(prod.stock) : 0,
          JSON.stringify(prod.colorImages || {}),
        ]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
};

/** Inserts any seed rows that are missing (by id). Safe when DB already has data. */
const mergeSeedProducts = async (products) => {
  if (!products?.length) return;
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    for (const prod of products) {
      const id = String(prod.id);
      await client.query(
        `INSERT INTO products (id, name, description, price, original_price, discount, category, colors, sizes, image, available, stock, color_images)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          prod.name,
          prod.description || '',
          Number(prod.price || 0),
          Number(prod.originalPrice ?? prod.price ?? 0),
          prod.discount || '',
          prod.category || 'Other',
          JSON.stringify(Array.isArray(prod.colors) ? prod.colors : []),
          JSON.stringify(Array.isArray(prod.sizes) ? prod.sizes : []),
          prod.image || '',
          prod.available !== false,
          Number.isFinite(Number(prod.stock)) ? Number(prod.stock) : 0,
          JSON.stringify(prod.colorImages || {}),
        ]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
};

/** First image per color only — enough for shop cards without heavy galleries */
const buildColorPreviews = (row) => {
  let raw = row.color_images || row.color_Images || row.COLOR_IMAGES || row.colorimages;
  if (!raw) return {};
  try {
    raw = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object') return {};
  const previews = {};
  Object.entries(raw).forEach(([key, val]) => {
    const first = Array.isArray(val) ? val.find(Boolean) : val;
    if (first) previews[key] = [first];
  });
  return previews;
};

const rowToLightweightProduct = (row) => {
  if (!row) return null;
  const description = String(row.description || '');
  return {
    id: row.id,
    name: row.name,
    description: description.length > 180 ? `${description.slice(0, 177)}...` : description,
    price: Number(row.price),
    originalPrice: Number(row.original_price),
    discount: row.discount || '',
    category: row.category || 'Other',
    colors: jsonbToStringArray(row.colors),
    sizes: jsonbToStringArray(row.sizes),
    image: row.image || '',
    available: row.available === true || row.available === 'true' || row.available === 1 || row.available === null || row.available === undefined,
    stock: Number(row.stock || 0),
    type: row.type || '',
    colorImages: buildColorPreviews(row),
    variations: (() => {
      try {
        const raw = row.variations;
        if (!raw) return {};
        return typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch {
        return {};
      }
    })(),
    backend_update_timestamp: Date.now(),
  };
};

const listProducts = async (full = false) => {
  const p = getPool();
  const sql = full
    ? `SELECT id, name, description, price, original_price, discount, category, colors, sizes, image, available, stock, color_images, variations, type, created_at
       FROM products ORDER BY created_at DESC, id DESC`
    : `SELECT id, name, description, price, original_price, discount, category, colors, sizes, image, available, stock, color_images, variations, type, created_at
       FROM products ORDER BY created_at DESC, id DESC`;
  const { rows } = await p.query(sql);
  return rows.map(full ? rowToProduct : rowToLightweightProduct);
};

const getProductById = async (id) => {
  const p = getPool();
  const { rows } = await p.query(
    `SELECT id, name, description, price, original_price, discount, category, colors, sizes, image, available, stock, color_images, variations, type
     FROM products WHERE id = $1`,
    [String(id)]
  );
  console.log('--- GET PRODUCT BY ID DB ROW ---');
  console.log('Row Keys:', rows[0] ? Object.keys(rows[0]) : 'No row');
  return rows[0] ? rowToProduct(rows[0]) : null;
};

const insertProduct = async (body) => {
  console.log('\n========================================');
  console.log('🟢 INSERT PRODUCT CALLED');
  console.log('========================================');
  console.log('📥 RAW REQUEST BODY:', JSON.stringify(body, null, 2));

  const id = `P-${Date.now()}`;
  let product = {
    id,
    name: body.name,
    description: body.description || '',
    price: Number(body.price || 0),
    originalPrice: Number(body.originalPrice || body.price || 0),
    discount: body.discount || '',
    category: body.category || 'Other',
    colors: Array.isArray(body.colors) ? body.colors : [],
    sizes: Array.isArray(body.sizes) ? body.sizes : [],
    image: body.image || '',
    stock: Number.isFinite(Number(body.stock)) ? Number(body.stock) : 0,
    // Default visible on store unless admin explicitly unchecks Available
    available: body.available === false || body.available === 'false' ? false : true,
    colorImages: body.colorImages || {},
    variations: body.variations || {},
    type: body.type || '',
  };

  // Process Base64 images to file paths
  product = await processProductImages(product, id);

  console.log('✅ PROCESSED PRODUCT TO INSERT:', JSON.stringify(product, null, 2));

  try {
    const p = getPool();
    console.log('📡 CONNECTING TO DATABASE AND EXECUTING INSERT...');
    await p.query(
      `INSERT INTO products (id, name, description, price, original_price, discount, category, colors, sizes, image, available, stock, color_images, variations, type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13::jsonb,$14::jsonb,$15)`,
      [
        product.id,
        product.name,
        product.description,
        product.price,
        product.originalPrice,
        product.discount,
        product.category,
        JSON.stringify(product.colors),
        JSON.stringify(product.sizes),
        product.image,
        product.available,
        product.stock,
        JSON.stringify(product.colorImages),
        JSON.stringify(product.variations),
        product.type,
      ]
    );
    console.log('✅ PRODUCT INSERTED SUCCESSFULLY! ID:', product.id);
    return product;
  } catch (e) {
    console.error('❌ FAILED TO INSERT PRODUCT!');
    console.error('  ERROR NAME:', e.name);
    console.error('  ERROR MESSAGE:', e.message);
    console.error('  ERROR CODE:', e.code);
    console.error('  ERROR STACK:', e.stack);
    throw e;
  }
};

const updateProduct = async (id, body, prev) => {
  console.log('\n========================================');
  console.log('🟡 UPDATE PRODUCT CALLED');
  console.log('========================================');
  console.log('📥 PRODUCT ID TO UPDATE:', id);
  console.log('📥 RAW REQUEST BODY:', JSON.stringify(body, null, 2));
  console.log('📥 PREVIOUS PRODUCT STATE:', JSON.stringify(prev, null, 2));

  let next = {
    ...prev,
    name: body.name ?? prev.name,
    description: body.description ?? prev.description,
    price: body.price !== undefined ? Number(body.price) : prev.price,
    originalPrice: body.originalPrice !== undefined ? Number(body.originalPrice) : prev.originalPrice,
    discount: body.discount ?? prev.discount,
    category: body.category ?? prev.category,
    colors: Array.isArray(body.colors) ? body.colors : prev.colors,
    sizes: Array.isArray(body.sizes) ? body.sizes : prev.sizes,
    image: body.image ?? prev.image,
    available: body.available !== undefined ? !!body.available : prev.available,
    stock: body.stock !== undefined ? Number(body.stock) : prev.stock,
    colorImages: body.colorImages ?? prev.colorImages ?? {},
    variations: body.variations ?? prev.variations ?? {},
    type: body.type ?? prev.type ?? '',
  };

  // Process Base64 images to file paths
  next = await processProductImages(next, id);

  console.log('✅ UPDATED PRODUCT STATE (NEXT):', JSON.stringify(next, null, 2));

  try {
    const p = getPool();
    console.log('📡 CONNECTING TO DATABASE AND EXECUTING UPDATE...');
    await p.query(
      `UPDATE products SET
        name = $2, description = $3, price = $4, original_price = $5, discount = $6, category = $7,
        colors = $8::jsonb, sizes = $9::jsonb, image = $10, available = $11, stock = $12, color_images = $13::jsonb, variations = $14::jsonb, type = $15
       WHERE id = $1`,
      [
        String(id),
        next.name,
        next.description,
        next.price,
        next.originalPrice,
        next.discount,
        next.category,
        JSON.stringify(next.colors),
        JSON.stringify(next.sizes),
        next.image,
        next.available,
        next.stock,
        JSON.stringify(next.colorImages),
        JSON.stringify(next.variations),
        next.type,
      ]
    );
    console.log('✅ PRODUCT UPDATED SUCCESSFULLY! ID:', id);
    return next;
  } catch (e) {
    console.error('❌ FAILED TO UPDATE PRODUCT!');
    console.error('  ERROR NAME:', e.name);
    console.error('  ERROR MESSAGE:', e.message);
    console.error('  ERROR CODE:', e.code);
    console.error('  ERROR STACK:', e.stack);
    throw e;
  }
};

const deleteProduct = async (id) => {
  const p = getPool();
  const { rowCount } = await p.query('DELETE FROM products WHERE id = $1', [String(id)]);
  return rowCount > 0;
};

const deleteAllProducts = async () => {
  const p = getPool();
  try {
    await p.query('DELETE FROM reviews');
  } catch (_) {
    // reviews table may not exist yet
  }
  const { rowCount } = await p.query('DELETE FROM products');
  return rowCount;
};

const applyOrderStock = async (items) => {
  const normalized = Array.isArray(items)
    ? items
        .map((it) => ({
          id: String(it?.id || ''),
          quantity: Math.max(0, Number(it?.quantity || 0)),
        }))
        .filter((it) => it.id && it.quantity > 0)
    : [];
  if (normalized.length === 0) return;

  const byId = new Map();
  for (const it of normalized) {
    byId.set(it.id, (byId.get(it.id) || 0) + it.quantity);
  }

  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    for (const [id, qty] of byId.entries()) {
      const { rows } = await client.query(
        `SELECT stock FROM products WHERE id = $1 FOR UPDATE`,
        [String(id)]
      );
      if (!rows[0]) throw new Error(`PRODUCT_NOT_FOUND:${id}`);
      const currentStock = Number(rows[0].stock || 0);
      if (currentStock < qty) throw new Error(`INSUFFICIENT_STOCK:${id}`);
      const nextStock = currentStock - qty;
      await client.query(
        `UPDATE products
         SET stock = $2, available = CASE WHEN $2 <= 0 THEN false ELSE available END
         WHERE id = $1`,
        [String(id), nextStock]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
};

const initProductsDb = async () => {
  await initProductsTable();
  // Only clear products if you want a fresh start—comment this out normally!
  // const p = getPool();
  // await p.query('DELETE FROM reviews');
  // const deleteResult = await p.query('DELETE FROM products');
  // console.log(`[initProductsDb] Cleared ${deleteResult.rowCount} products from database`);
};

module.exports = {
  getPool,
  initProductsDb,
  listProducts,
  getProductById,
  insertProduct,
  updateProduct,
  deleteProduct,
  deleteAllProducts,
  applyOrderStock,
  mergeSeedProducts,
  seedIfEmpty,
};
