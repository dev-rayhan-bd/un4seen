import axios from 'axios';
import config from '../../config';
import { ShopifyToken } from './shopify.model';
import AppError from '../../errors/AppError';
import httpStatus from 'http-status'
import { ShopifySelection } from './shopifySelection.model';
const SHOPIFY_URL = `https://un4seen.myshopify.com/admin/api/2024-04`;



export const getShopifyAccessToken = async () => {
  try {
    const response = await axios.post(
      `https://un4seen-decals.myshopify.com/admin/oauth/access_token`,
      {
        client_id: process.env.SHOPIFY_CLIENT_ID,
        client_secret: process.env.SHOPIFY_CLIENT_SECRET,
        grant_type: "client_credentials",
      }
    );
    return response.data.access_token;
  } catch (error) {
    console.error("Error fetching Shopify Token", error);
  }
};



export const getValidShopifyToken = async () => {
  let tokenData = await ShopifyToken.findOne().sort({ createdAt: -1 });
  const now = new Date();

  if (!tokenData || new Date(tokenData.expiresAt).getTime() - now.getTime() < 600000) {
    console.log("🔄 Fetching fresh Shopify token...");
    
    const response = await axios.post(`https://un4seen.myshopify.com/admin/oauth/access_token`, {
      client_id: process.env.SHOPIFY_CLIENT_ID,
      client_secret: process.env.SHOPIFY_CLIENT_SECRET,
      grant_type: 'client_credentials',
    });

    const { access_token, expires_in } = response.data;
    const expiresAt = new Date(Date.now() + expires_in * 1000);


    tokenData = await ShopifyToken.findOneAndUpdate(
      {}, 
      { accessToken: access_token, expiresAt }, 
      { upsert: true, new: true }
    );
  }
  return tokenData?.accessToken;
};


export const createShopifyDiscountCode = async (amount: number) => {

  const accessToken = await getValidShopifyToken(); 


  const priceRuleResponse = await axios.post(`${SHOPIFY_URL}/price_rules.json`, {
    price_rule: {
      title: `REWARD-${Date.now()}`,
      value: `-${amount}.00`,
      target_type: "line_item",
      target_selection: "all",
      allocation_method: "across",
      value_type: "fixed_amount",
      customer_selection: "all",
      starts_at: new Date().toISOString(),
      usage_limit: 1
    }
  }, {
    headers: { 'X-Shopify-Access-Token': accessToken }
  });

  const ruleId = priceRuleResponse.data.price_rule.id;
  const randomCode = Math.random().toString(36).substring(2, 10).toUpperCase();

  const discountResponse = await axios.post(`${SHOPIFY_URL}/price_rules/${ruleId}/discount_codes.json`, {
    discount_code: { code: `SHRED-${randomCode}` }
  }, {
    headers: { 'X-Shopify-Access-Token': accessToken }
  });

  return discountResponse.data.discount_code.code;
};


const SHOPIFY_DOMAIN = process.env.SHOPIFY_STORE_NAME 
const API_VERSION = "2024-04";

let productCache: any[] = [];
let lastCacheTime = 0;
const CACHE_DURATION = 30 * 60 * 1000; // 30 mn chache

export const getShopifyProductsFromDB = async (query: Record<string, unknown>) => {
  try {
    const accessToken = await getValidShopifyToken();
    const baseUrl = `https://${SHOPIFY_DOMAIN}.myshopify.com/admin/api/${API_VERSION}`;

    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const vendor = (query.brand as string) || '';

    const currentTime = Date.now();


    if (productCache.length === 0 || (currentTime - lastCacheTime) > CACHE_DURATION) {
      console.log("🚀 Cache empty/expired. Fetching first 250 products...");


      const response = await axios.get(`${baseUrl}/products.json?limit=250`, {
        headers: { 'X-Shopify-Access-Token': accessToken },
        timeout: 10000 
      });

      productCache = response.data.products;
      lastCacheTime = currentTime;
    }


    let filteredProducts = productCache;
    if (vendor) {
      filteredProducts = productCache.filter(
        (p: any) => p.vendor.toLowerCase() === vendor.toLowerCase()
      );
    }


    const total = filteredProducts.length;
    const skip = (page - 1) * limit;
    const paginated = filteredProducts.slice(skip, skip + limit);


    const result = paginated.map((p: any) => {
      const variant = p.variants[0];
      const price = parseFloat(variant.price);
      const comparePrice = variant.compare_at_price ? parseFloat(variant.compare_at_price) : null;
      let discount = null;
      if (comparePrice && comparePrice > price) {
        discount = Math.round(((comparePrice - price) / comparePrice) * 100);
      }

      return {
        id: p.id,
        title: p.title,
        handle: p.handle,
        price: price.toFixed(2),
        compareAtPrice: comparePrice ? comparePrice.toFixed(2) : null,
        discountPercentage: discount ? `-${discount}%` : null,
        image: p.image?.src || "",
        brand: p.vendor,
        category: p.product_type,
        productUrl: `https://un4seendecals.com/products/${p.handle}?discount=SYNDICATE`
      };
    });


    return {
      meta: {
        page,
        limit,
        total,
        totalPage: Math.ceil(total / limit)
      },
      result
    };

  } catch (error: any) {
    console.error("❌ Shopify Error:", error.message);
    throw new AppError(httpStatus.INTERNAL_SERVER_ERROR, "Shopify products could not be loaded. Please try again.");
  }
};

// -----------------------------------------------------------------------new feature-------------------------------------------------


export const saveAdminSelection = async (ids: string[]) => {
  const formattedIds = (ids || []).map((id) => String(id));
  return await ShopifySelection.findOneAndUpdate(
    {}, 
    { $addToSet: { selectedProductIds: { $each: formattedIds } } }, 
    { upsert: true, new: true }
  );
};


export const getSelectedProductsForApp = async () => {

  const selection = await ShopifySelection.findOne();
  if (!selection || selection.selectedProductIds.length === 0) return [];

  const accessToken = await getValidShopifyToken();
  const ids = selection.selectedProductIds.join(',');

  const response = await axios.get(`${SHOPIFY_URL}/products.json?ids=${ids}`, {
    headers: { 'X-Shopify-Access-Token': accessToken }
  });

  return response.data.products.map((p: any) => {
    const variant = p.variants[0];
    const price = parseFloat(variant?.price || "0");
    const comparePrice = parseFloat(variant?.compare_at_price || "0");

    let discount = null;
    if (comparePrice > price) {
      discount = `${Math.round(((comparePrice - price) / comparePrice) * 100)}% OFF`;
    }

    return {
      id: p.id,                   
      title: p.title,               
      handle: p.handle,             
      price: price.toFixed(2),     
      compareAtPrice: comparePrice > 0 ? comparePrice.toFixed(2) : null, 
      discountPercentage: discount,  
      image: p.image?.src || (p.images.length > 0 ? p.images[0].src : null),
      brand: p.vendor,              
      category: p.product_type,     
     
      productUrl: `https://un4seendecals.com/products/${p.handle}?discount=SYNDICATE`
    };
  });
};






export const fetchAllProductsFromShopify = async (query: Record<string, any>) => {
  const accessToken = await getValidShopifyToken();
  const storeName = process.env.SHOPIFY_STORE_NAME || 'un4seen';
  const currentSelection = await ShopifySelection.findOne();
  const selectedIds = currentSelection ? currentSelection.selectedProductIds : [];

  const { limit = 50, page_info, title, vendor, product_type, category, brand, sku, searchTerm, search, keyword, filter, featured, isFeatured } = query;
  const generalSearch = searchTerm || search || keyword || title || sku;
  const targetVendor = vendor || brand;
  const targetCategory = product_type || category;

  const filterType = (filter || '').toString().toLowerCase();
  const featuredFlag = (featured || isFeatured || '').toString().toLowerCase();

  const isFeaturedFilter = filterType === 'featured' || featuredFlag === 'true' || featuredFlag === '1' || featuredFlag === 'featured';
  const isNotFeaturedFilter = filterType === 'not_featured' || filterType === 'not-featured' || featuredFlag === 'false' || featuredFlag === '0' || featuredFlag === 'not_featured' || featuredFlag === 'not-featured';

  // 0. DIRECT FEATURED PRODUCTS FETCH BY STORED IDS
  if (isFeaturedFilter) {
    if (selectedIds.length === 0) {
      return {
        meta: {
          next_page_info: '',
          prev_page_info: '',
          count: 0,
          totalPageProducts: 0,
          totalFeatured: 0,
          pageFeatured: 0,
          pageNotFeatured: 0,
          featuredCount: 0,
          notFeaturedCount: 0,
          stats: {
            totalPageProducts: 0,
            totalFeatured: 0,
            pageFeatured: 0,
            pageNotFeatured: 0
          }
        },
        result: []
      };
    }

    let rawProducts: any[] = [];
    const chunkSize = 250;
    for (let i = 0; i < selectedIds.length; i += chunkSize) {
      const chunkIds = selectedIds.slice(i, i + chunkSize).join(',');
      const SHOPIFY_URL = `https://${storeName}.myshopify.com/admin/api/2024-04/products.json`;
      const response = await axios.get(SHOPIFY_URL, {
        headers: { 'X-Shopify-Access-Token': accessToken },
        params: { ids: chunkIds, limit: chunkSize }
      });
      if (response.data?.products) {
        rawProducts.push(...response.data.products);
      }
    }

    let featuredProducts = rawProducts.map((p: any) => {
      const variant = p.variants ? p.variants[0] : null;
      const price = parseFloat(variant?.price || "0");
      const compareAtPrice = parseFloat(variant?.compare_at_price || "0");
      
      let discountPercentage = 0;
      if (compareAtPrice > price) {
        discountPercentage = Math.round(((compareAtPrice - price) / compareAtPrice) * 100);
      }

      const cleanDescription = p.body_html 
        ? p.body_html.replace(/<[^>]*>?/gm, '').substring(0, 120) + '...'
        : "No description available";

      const allSkus = p.variants?.map((v: any) => v.sku).filter(Boolean) || [];

      return {
        id: p.id,
        title: p.title,
        handle: p.handle,
        sku: variant?.sku || (allSkus.length > 0 ? allSkus[0] : ""),
        skus: allSkus,
        description: cleanDescription,
        vendor: p.vendor, 
        category: p.product_type,
        tags: typeof p.tags === 'string' ? p.tags.split(',') : (Array.isArray(p.tags) ? p.tags : []), 
        status: p.status,
        image: p.image?.src || (p.images && p.images.length > 0 ? p.images[0].src : null),
        price: price.toFixed(2),
        currency: "NZD",
        compareAtPrice: compareAtPrice > 0 ? compareAtPrice.toFixed(2) : null,
        discountPercentage: discountPercentage > 0 ? `${discountPercentage}% OFF` : null,
        isOnSale: compareAtPrice > price,
        inventory: variant?.inventory_quantity || 0,
        stockStatus: (variant?.inventory_quantity || 0) > 0 ? "In Stock" : "Out of Stock",
        publishedAt: p.published_at,
        shopifyUrl: `https://${storeName}.myshopify.com/products/${p.handle}`,
        isSelected: true,
        isFeatured: true
      };
    });

    if (generalSearch) {
      const searchStr = generalSearch.toString().toLowerCase();
      featuredProducts = featuredProducts.filter((p: any) =>
        p.title?.toLowerCase().includes(searchStr) ||
        p.vendor?.toLowerCase().includes(searchStr) ||
        p.category?.toLowerCase().includes(searchStr) ||
        p.sku?.toLowerCase().includes(searchStr) ||
        p.skus?.some((s: string) => s?.toLowerCase().includes(searchStr))
      );
    }
    if (targetVendor) {
      featuredProducts = featuredProducts.filter((p: any) => p.vendor?.toLowerCase() === targetVendor.toString().toLowerCase());
    }
    if (targetCategory) {
      featuredProducts = featuredProducts.filter((p: any) => p.category?.toLowerCase() === targetCategory.toString().toLowerCase());
    }

    const totalMatchingFeatured = featuredProducts.length;
    const pageNum = Number(query.page) || 1;
    const limitNum = Number(query.limit) || 50;
    const skip = (pageNum - 1) * limitNum;
    const paginatedResult = featuredProducts.slice(skip, skip + limitNum);

    return {
      meta: {
        next_page_info: '',
        prev_page_info: '',
        count: paginatedResult.length,
        totalPageProducts: totalMatchingFeatured,
        totalFeatured: selectedIds.length,
        pageFeatured: paginatedResult.length,
        pageNotFeatured: 0,
        featuredCount: paginatedResult.length,
        notFeaturedCount: 0,
        stats: {
          totalPageProducts: totalMatchingFeatured,
          totalFeatured: selectedIds.length,
          pageFeatured: paginatedResult.length,
          pageNotFeatured: 0
        }
      },
      result: paginatedResult
    };
  }

  let products: any[] = [];
  let nextPageToken = '';
  let prevPageToken = '';

  // 1. NATIVE SHOPIFY GRAPHQL FULL-TEXT SEARCH (Used when search query is provided without REST page_info)
  if (generalSearch && !page_info) {
    try {
      const graphqlUrl = `https://${storeName}.myshopify.com/admin/api/2024-04/graphql.json`;
      const gqlQuery = `
        query getProducts($q: String!, $first: Int!) {
          products(first: $first, query: $q) {
            edges {
              node {
                id
                title
                handle
                descriptionHtml
                vendor
                productType
                tags
                status
                publishedAt
                featuredImage { url }
                images(first: 1) { nodes { url } }
                variants(first: 10) {
                  nodes {
                    id
                    sku
                    price
                    compareAtPrice
                    inventoryQuantity
                  }
                }
              }
            }
          }
        }
      `;

      let queryStr = generalSearch.toString().trim();
      if (sku) queryStr = `sku:${sku}`;
      else if (targetVendor && !searchTerm && !search) queryStr = `vendor:${targetVendor}`;
      else if (targetCategory && !searchTerm && !search) queryStr = `product_type:${targetCategory}`;

      const gqlResponse = await axios.post(
        graphqlUrl,
        {
          query: gqlQuery,
          variables: {
            q: queryStr,
            first: Math.min(Number(limit) || 50, 250),
          },
        },
        {
          headers: {
            'X-Shopify-Access-Token': accessToken,
            'Content-Type': 'application/json',
          },
        }
      );

      const edges = gqlResponse.data?.data?.products?.edges || [];

      if (edges.length > 0) {
        products = edges.map((edge: any) => {
          const p = edge.node;
          const numericId = p.id ? p.id.replace('gid://shopify/Product/', '') : '';
          const variants = p.variants?.nodes || [];
          const variant = variants[0];
          const price = parseFloat(variant?.price || "0");
          const compareAtPrice = parseFloat(variant?.compareAtPrice || "0");
          
          let discountPercentage = 0;
          if (compareAtPrice > price) {
            discountPercentage = Math.round(((compareAtPrice - price) / compareAtPrice) * 100);
          }

          const cleanDescription = p.descriptionHtml 
            ? p.descriptionHtml.replace(/<[^>]*>?/gm, '').substring(0, 120) + '...'
            : "No description available";

          const allSkus = variants.map((v: any) => v.sku).filter(Boolean);
          const isSelected = selectedIds.includes(numericId);

          return {
            id: numericId,
            title: p.title,
            handle: p.handle,
            sku: variant?.sku || (allSkus.length > 0 ? allSkus[0] : ""),
            skus: allSkus,
            description: cleanDescription,
            vendor: p.vendor, 
            category: p.productType,
            tags: p.tags || [], 
            status: (p.status || 'active').toLowerCase(),
            image: p.featuredImage?.url || p.images?.nodes?.[0]?.url || null,
            price: price.toFixed(2),
            currency: "NZD",
            compareAtPrice: compareAtPrice > 0 ? compareAtPrice.toFixed(2) : null,
            discountPercentage: discountPercentage > 0 ? `${discountPercentage}% OFF` : null,
            isOnSale: compareAtPrice > price,
            inventory: variant?.inventoryQuantity || 0,
            stockStatus: (variant?.inventoryQuantity || 0) > 0 ? "In Stock" : "Out of Stock",
            publishedAt: p.publishedAt,
            shopifyUrl: `https://${storeName}.myshopify.com/products/${p.handle}`,
            isSelected,
            isFeatured: isSelected
          };
        });
      }
    } catch (gqlErr: any) {
      console.error('⚠️ GraphQL search failed, falling back to REST API:', gqlErr.message);
    }
  }

  // 2. REST API FALLBACK (Default list view or pagination)
  if (products.length === 0) {
    const SHOPIFY_URL = `https://${storeName}.myshopify.com/admin/api/2024-04/products.json`;
    let params: any = { limit: Math.min(Number(limit) || 50, 250) };

    if (page_info) {
      params.page_info = page_info;
    } else {
      if (title) params.title = title;
      if (targetVendor) params.vendor = targetVendor;
      if (targetCategory) params.product_type = targetCategory;
    }

    const response = await axios.get(SHOPIFY_URL, {
      headers: { 'X-Shopify-Access-Token': accessToken },
      params
    });

    let rawProducts = response.data?.products || [];

    products = rawProducts.map((p: any) => {
      const variant = p.variants[0];
      const price = parseFloat(variant?.price || "0");
      const compareAtPrice = parseFloat(variant?.compare_at_price || "0");
      
      let discountPercentage = 0;
      if (compareAtPrice > price) {
        discountPercentage = Math.round(((compareAtPrice - price) / compareAtPrice) * 100);
      }

      const cleanDescription = p.body_html 
        ? p.body_html.replace(/<[^>]*>?/gm, '').substring(0, 120) + '...'
        : "No description available";
      const pId = p.id.toString();

      const allSkus = p.variants?.map((v: any) => v.sku).filter(Boolean) || [];
      const isSelected = selectedIds.includes(pId);

      return {
        id: p.id,
        title: p.title,
        handle: p.handle,
        sku: variant?.sku || (allSkus.length > 0 ? allSkus[0] : ""),
        skus: allSkus,
        description: cleanDescription,
        vendor: p.vendor, 
        category: p.product_type,
        tags: p.tags ? (typeof p.tags === 'string' ? p.tags.split(',') : p.tags) : [], 
        status: p.status, // active, draft, or archived
        image: p.image?.src || (p.images.length > 0 ? p.images[0].src : null),
        price: price.toFixed(2),
        currency: "NZD",
        compareAtPrice: compareAtPrice > 0 ? compareAtPrice.toFixed(2) : null,
        discountPercentage: discountPercentage > 0 ? `${discountPercentage}% OFF` : null,
        isOnSale: compareAtPrice > price,
        inventory: variant?.inventory_quantity || 0,
        stockStatus: (variant?.inventory_quantity || 0) > 0 ? "In Stock" : "Out of Stock",
        publishedAt: p.published_at,
        shopifyUrl: `https://${storeName}.myshopify.com/products/${p.handle}`,
        isSelected,
        isFeatured: isSelected
      };
    });

    const linkHeader = response.headers['link'];
    if (linkHeader) {
      const nextMatch = linkHeader.match(/page_info=([^>]+)>;\s*rel="next"/);
      if (nextMatch) nextPageToken = nextMatch[1];

      const prevMatch = linkHeader.match(/page_info=([^>]+)>;\s*rel="previous"/);
      if (prevMatch) prevPageToken = prevMatch[1];
    }
  }

  // Additional in-memory filtering for vendor/category if provided and not handled upstream
  if (targetVendor && products.length > 0) {
    products = products.filter((p: any) => p.vendor?.toLowerCase() === targetVendor.toString().toLowerCase());
  }
  if (targetCategory && products.length > 0) {
    products = products.filter((p: any) => p.category?.toLowerCase() === targetCategory.toString().toLowerCase());
  }

  // Calculate statistics BEFORE applying tab filters
  const totalFeatured = selectedIds.length;
  const totalPageProducts = products.length;
  const pageFeatured = products.filter((p: any) => p.isSelected).length;
  const pageNotFeatured = products.filter((p: any) => !p.isSelected).length;

  // Apply tab filtering ('all', 'featured', 'not_featured')
  let filteredResult = products;

  if (isFeaturedFilter) {
    filteredResult = products.filter((p: any) => p.isSelected);
  } else if (isNotFeaturedFilter) {
    filteredResult = products.filter((p: any) => !p.isSelected);
  }

  return {
    meta: {
      next_page_info: nextPageToken,
      prev_page_info: prevPageToken,
      count: filteredResult.length,
      totalPageProducts,
      totalFeatured,
      pageFeatured,
      pageNotFeatured,
      featuredCount: pageFeatured,
      notFeaturedCount: pageNotFeatured,
      stats: {
        totalPageProducts,
        totalFeatured,
        pageFeatured,
        pageNotFeatured
      }
    },
    result: filteredResult
  };
};

export const toggleAdminSelection = async (productId: string) => {
  const selection = await ShopifySelection.findOne();

  if (!selection) {

    return await ShopifySelection.create({ selectedProductIds: [productId] });
  }

  const isAlreadySelected = selection.selectedProductIds.includes(productId);

  if (isAlreadySelected) {
  
    return await ShopifySelection.findOneAndUpdate(
      {},
      { $pull: { selectedProductIds: productId } },
      { new: true }
    );
  } else {

    return await ShopifySelection.findOneAndUpdate(
      {},
      { $addToSet: { selectedProductIds: productId } },
      { new: true }
    );
  }
};

/**
 * Fetch user orders from Shopify Admin API by user email and map data for mobile app with pagination.
 */
export const getMyOrdersFromShopify = async (email: string, query: Record<string, unknown> = {}) => {
  if (!email) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Email is required to fetch orders.');
  }

  const page = Number(query.page) || 1;
  const limit = Number(query.limit) || 10;

  const accessToken = await getValidShopifyToken();
  const storeName = process.env.SHOPIFY_STORE_NAME || 'un4seen';
  const shopifyOrdersUrl = `https://${storeName}.myshopify.com/admin/api/2024-04/orders.json?email=${encodeURIComponent(email)}&status=any`;

  try {
    const response = await axios.get(shopifyOrdersUrl, {
      headers: {
        'X-Shopify-Access-Token': accessToken,
      },
    });

    const orders = response.data?.orders || [];

    const mappedOrders = orders.map((order: any) => {
      const fulfillments = order.fulfillments || [];
      const firstFulfillment = fulfillments.length > 0 ? fulfillments[0] : null;

      // Extract tracking info cleanly from fulfillments[0]
      const trackingInfo = {
        number: firstFulfillment?.tracking_number || (firstFulfillment?.tracking_numbers && firstFulfillment.tracking_numbers[0]) || '',
        url: firstFulfillment?.tracking_url || (firstFulfillment?.tracking_urls && firstFulfillment.tracking_urls[0]) || '',
        company: firstFulfillment?.tracking_company || '',
      };

      // Map line items
      const items = (order.line_items || []).map((item: any) => ({
        title: item.title || '',
        quantity: item.quantity || 0,
        price: item.price || '0.00',
      }));

      // Timeline Logic:
      // 1: Order Placed (Default)
      // 2: Payment Confirmed (if financial_status === 'paid')
      // 3: Shipped (if fulfillment_status === 'fulfilled')
      // 4: Delivered (based on tracking info / shipment_status if available)
      const financialStatus = order.financial_status || '';
      const fulfillmentStatus = order.fulfillment_status || 'unfulfilled';
      const shipmentStatus = firstFulfillment?.shipment_status || '';

      let currentStep = 1;
      let orderStatus = 'Order Placed';

      if (shipmentStatus === 'delivered' || fulfillmentStatus === 'delivered') {
        currentStep = 4;
        orderStatus = 'Delivered';
      } else if (fulfillmentStatus === 'fulfilled' || (firstFulfillment && firstFulfillment.tracking_number)) {
        currentStep = 3;
        orderStatus = 'Shipped';
      } else if (financialStatus === 'paid') {
        currentStep = 2;
        orderStatus = 'In Progress';
      } else {
        currentStep = 1;
        orderStatus = 'Order Placed';
      }

      return {
        id: order.id,
        orderNumber: order.name || `#${order.order_number}`,
        totalPrice: order.total_price || '0.00',
        currency: order.currency || 'NZD',
        date: order.created_at,
        orderStatus,
        paymentStatus: financialStatus,
        fulfillmentStatus: fulfillmentStatus,
        trackingInfo,
        items,
        currentStep,
      };
    });

    const total = mappedOrders.length;
    const skip = (page - 1) * limit;
    const paginatedOrders = mappedOrders.slice(skip, skip + limit);

    return {
      meta: {
        page,
        limit,
        total,
        totalPage: Math.ceil(total / limit) || 1,
      },
      result: paginatedOrders,
    };
  } catch (error: any) {
    console.error('❌ Error fetching Shopify orders:', error.response?.data || error.message);
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      'Failed to fetch user orders from Shopify.'
    );
  }
};

const ORDER_FIELDS =
  'id,email,customer,billing_address,shipping_address,created_at,processed_at,cancelled_at,financial_status,line_items';

/** A customer's orders, used to check membership payments. Throws if Shopify can't be reached. */
export const fetchCustomerOrders = async (customerId: string): Promise<any[]> => {
  const accessToken = await getValidShopifyToken();
  const response = await axios.get(`${SHOPIFY_URL}/orders.json`, {
    params: { customer_id: customerId, status: 'any', limit: 250, fields: ORDER_FIELDS },
    headers: { 'X-Shopify-Access-Token': accessToken },
    timeout: 10000,
  });
  return response.data?.orders || [];
};

export const fetchOrderById = async (orderId: string): Promise<any | null> => {
  const accessToken = await getValidShopifyToken();
  const response = await axios.get(`${SHOPIFY_URL}/orders/${encodeURIComponent(orderId)}.json`, {
    params: { fields: ORDER_FIELDS },
    headers: { 'X-Shopify-Access-Token': accessToken },
    timeout: 10000,
  });
  return response.data?.order || null;
};
