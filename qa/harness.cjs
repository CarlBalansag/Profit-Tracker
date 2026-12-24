// Isolated QA only: actual API routers + in-memory fixtures. Never loads .env or connects to a database.
process.env.CARD_CATALOG_SYNC='off'; // never download the real card catalog from tests
const { createRequire } = require('node:module');
const path = require('node:path');
const requireApi = createRequire(path.resolve(__dirname, '../profit-tracker-api/package.json'));
const express = requireApi('express');
const { randomUUID } = require('node:crypto');
const ids = { user:'11111111-1111-4111-8111-111111111111', other:'22222222-2222-4222-8222-222222222222', inventory:'33333333-3333-4333-8333-333333333333', sale:'44444444-4444-4444-8444-444444444444', vendor:'55555555-5555-4555-8555-555555555555', card:'66666666-6666-4666-8666-666666666666', platform:'77777777-7777-4777-8777-777777777777', foreign:'88888888-8888-4888-8888-888888888888' };
let db, calls, faults;
function reset() {
  calls=[]; faults={};
  { const k=requireApi.resolve('./services/cashouts/commits.js'); if(require.cache[k]) require.cache[k].exports._resetWriteLimits?.(); } // cashout write rate limit starts fresh per test
  db={user:[{id:ids.user,username:'QA Fixture',tutorial_seen:true,calendar_token:'qa-only-token',accounting_preferences:null}],
    platform:[{id:ids.vendor,user_id:ids.user,name:'QA Store',type:'Vendor',fee_pct:0},{id:ids.platform,user_id:ids.user,name:'QA Marketplace',type:'Marketplace',fee_pct:12,address:'QA address',notes:'Preserve notes',tax_exempt_place:false},{id:ids.foreign,user_id:ids.other,name:'Other user private platform',type:'Marketplace',notes:'PRIVATE'}],
    paymentMethod:[{id:ids.card,user_id:ids.user,name:'QA Credit Card',type:'Credit',default_cashback_rate:2,category_rates:'[]',statement_close_day:15,due_day:10,credit_limit:5000,min_payment_pct:2}],
    inventory:[{id:ids.inventory,user_id:ids.user,product_name:'QA Multi-unit Sneaker',vendor_id:ids.vendor,payment_method_id:ids.card,unit_purchase_cost:100,qty_purchased:5,qty_on_hand:3,sales_tax:40,shipping_cost_inbound:20,fees:10,gift_card_amount:50,cashback_earned:10.4,status:'PURCHASED',category:'Shoes',purchase_date:new Date('2026-09-01T12:00:00Z'),created_at:new Date(),tracking_number:'9400111899223856928499',receipt_url:null,tax_exempt:false,refunded_amount:0,refunded_qty:0}],
    sales:[{id:ids.sale,inventory_id:ids.inventory,platform_id:ids.platform,buyer_id:null,quantity:2,unit_price:150,commission_fee:15,sale_shipping:12,sale_tax_collected:8,taxable:true,customer_tax_exempt:false,status:'SOLD',sale_date:new Date('2026-09-03T12:00:00Z'),payout_date:null,paid_at:null,paid_amount:null,paid_reference:null,payout_account:null,payout_short_amount:null,refunded_amount:0,refunded_qty:0}],
    expense:[{id:randomUUID(),user_id:ids.user,name:'QA Storage',amount:25,tax_version:0,date:new Date('2026-09-01T12:00:00Z'),category:'Storage'}],recurringExpense:[],taxYearSetting:[],taxForm1099K:[],taxProfile:[],taxReserveEntry:[],taxPayment:[],taxMileageTrip:[],taxAsset:[],taxReportSnapshot:[],emailAccount:[],emailMessage:[],emailFolderCursor:[],emailOrder:[],emailMatch:[],emailMerchantRule:[],emailStoreCandidate:[],reminder:[],cardBill:[],cardPayment:[],todoState:[],pushSubscription:[],notificationSettings:[],notificationSent:[],cardCatalog:[],refund:[],account:[],goal:[],calendarEvent:[],productNote:[],authAttemptBucket:[],buyer:[],invoice:[],invoiceLine:[],apiKey:[],mcpWriteLog:[],changeLog:[],activityLog:[],transactionNote:[],attachment:[],cashoutConnection:[],cashoutDealSnapshot:[],cashoutItemMatch:[],cashoutCommitment:[],cashoutReceivedItem:[],clientRequest:[],cashoutWriteLog:[],importBatch:[],cashoutDeal:[],cashoutDealAlert:[],discordDealCursor:[],errorReport:[],dashboardNote:[],friendSettings:[],follow:[],followBlock:[],friendInvite:[]};
}
reset();
function relations(model,row,key) {
  if(model==='inventory'&&key==='vendor') return ['platform',db.platform.find(x=>x.id===row.vendor_id)||null];
  if(model==='inventory'&&key==='account') return ['account',row.account_id?(db.account.find(x=>x.id===row.account_id)||null):null];
  if((model==='inventory'||model==='expense'||model==='recurringExpense'||model==='goal')&&key==='payment_method') return ['paymentMethod',db.paymentMethod.find(x=>x.id===row.payment_method_id)||null];
  if(model==='inventory'&&key==='sales') return ['sales',db.sales.filter(x=>x.inventory_id===row.id)];
  if((model==='inventory'||model==='sales')&&key==='refunds') return ['refund',db.refund.filter(x=>model==='inventory'?x.inventory_id===row.id:x.sale_id===row.id)];
  if(model==='refund'&&key==='sale') return ['sales',row.sale_id?(db.sales.find(x=>x.id===row.sale_id)||null):null];
  if(model==='refund'&&key==='inventory') return ['inventory',row.inventory_id?(db.inventory.find(x=>x.id===row.inventory_id)||null):null];
  if(model==='sales'&&key==='inventory') return ['inventory',db.inventory.find(x=>x.id===row.inventory_id)||null];
  if((model==='sales'||model==='account')&&key==='platform') return ['platform',db.platform.find(x=>x.id===row.platform_id)||null];
  if(model==='sales'&&key==='sale_shipping_payment_method') return ['paymentMethod',row.sale_shipping_payment_method_id?(db.paymentMethod.find(x=>x.id===row.sale_shipping_payment_method_id)||null):null];
  if(key==='buyer') return ['buyer',row.buyer_id?(db.buyer.find(x=>x.id===row.buyer_id)||null):null];
  if(model==='apiKey'&&key==='user') return ['user',db.user.find(x=>x.id===row.user_id)||null];
  if(model==='platform'&&key==='accounts') return ['account',db.account.filter(x=>x.platform_id===row.id)];
  if(model==='cashoutConnection'&&key==='platform') return ['platform',row.platform_id?(db.platform.find(x=>x.id===row.platform_id)||null):null];
  if(model==='cashoutDealSnapshot'&&key==='connection') return ['cashoutConnection',db.cashoutConnection.find(x=>x.id===row.connection_id)||null];
  if(model==='cashoutReceivedItem'&&key==='connection') return ['cashoutConnection',db.cashoutConnection.find(x=>x.id===row.connection_id)||null];
  if(model==='cashoutCommitment'&&key==='connection') return ['cashoutConnection',db.cashoutConnection.find(x=>x.id===row.connection_id)||null];
  if(model==='cardPayment'&&key==='paid_from') return ['paymentMethod',row.paid_from_id?(db.paymentMethod.find(x=>x.id===row.paid_from_id)||null):null];
  if(model==='reminder'&&key==='payment_method') return ['paymentMethod',row.payment_method_id?(db.paymentMethod.find(x=>x.id===row.payment_method_id)||null):null];
  if(model==='sales'&&key==='cashout_commitment') return ['cashoutCommitment',db.cashoutCommitment.find(x=>x.sale_id===row.id)||null];
  if(model==='invoice'&&key==='buyer') return ['buyer',db.buyer.find(x=>x.id===row.buyer_id)||null];
  if(model==='invoice'&&key==='lines') return ['invoiceLine',db.invoiceLine.filter(x=>x.invoice_id===row.id)];
  if(model==='invoiceLine'&&key==='invoice') return ['invoice',db.invoice.find(x=>x.id===row.invoice_id)||null];
  if(model==='cashoutDealAlert'&&key==='deal') return ['cashoutDeal',db.cashoutDeal.find(x=>x.id===row.deal_id)||null];
  if(model==='cashoutCommitment'&&key==='sale') return ['sales',row.sale_id?(db.sales.find(x=>x.id===row.sale_id)||null):null];
  if(model==='follow'&&(key==='follower'||key==='followee')) return ['user',db.user.find(x=>x.id===row[key+'_id'])||null];
  if(model==='followBlock'&&(key==='blocker'||key==='blocked')) return ['user',db.user.find(x=>x.id===row[key+'_id'])||null];
  if(model==='friendInvite'&&key==='user') return ['user',db.user.find(x=>x.id===row.user_id)||null];
  return null;
}
// Postgres LIKE reads \%, \_ and \\ as the plain characters; so does this fake.
const unlike=(x)=>String(x).replace(/\\([\\%_])/g,'$1');
function matches(model,row,where={}) {
  return Object.entries(where).every(([k,v])=>{
    if(k==='OR')return v.some(w=>matches(model,row,w));
    if(k==='AND')return v.every(w=>matches(model,row,w));
    // Compound unique key (Prisma's user_id_year: { user_id, year }).
    if(v&&typeof v==='object'&&!(v instanceof Date)&&!(k in row)&&Object.keys(v).join('_')===k)return matches(model,row,v);
    const rel=relations(model,row,k); if(rel)return rel[1]&&matches(rel[0],rel[1],v);
    // A compound unique (`user_id_key: { user_id, key }`) is its fields ANDed.
    if(v&&typeof v==='object'&&!(v instanceof Date)&&!(k in row)&&k===Object.keys(v).join('_'))return matches(model,row,v);
    if(v&&typeof v==='object'&&!(v instanceof Date))return Object.entries(v).every(([op,x])=>op==='gte'?row[k]>=x:op==='lte'?row[k]<=x:op==='lt'?row[k]<x:op==='gt'?row[k]>x:op==='not'?row[k]!==x:op==='equals'?(v.mode==='insensitive'?String(row[k]).toLowerCase()===String(x).toLowerCase():row[k]===x):op==='in'?x.includes(row[k]):op==='notIn'?!x.includes(row[k]):op==='contains'?(row[k]!=null&&(v.mode==='insensitive'?String(row[k]).toLowerCase().includes(unlike(x).toLowerCase()):String(row[k]).includes(unlike(x)))):true);
    // A real column is NULL, never undefined: a `field: null` filter matches a
    // fixture row that simply omits the field.
    if(v===null)return row[k]==null;
    if(v instanceof Date)return row[k] instanceof Date&&row[k].getTime()===v.getTime();
    return row[k]===v;
  });
}
function project(model,row,args={}) {
  if(!row)return null;
  const result=args.select?{}:{...row};
  for(const [k,v] of Object.entries(args.select||args.include||{})) {
    if(!v)continue;
    const rel=relations(model,row,k);
    result[k]=rel?(Array.isArray(rel[1])?rel[1].map(x=>project(rel[0],x,v===true?{}:v)):project(rel[0],rel[1],v===true?{}:v)):row[k];
  }
  return structuredClone(result);
}
const prisma={};
for(const model of Object.keys(db)) {
  prisma[model]={};
  for(const op of ['findMany','count','findUnique','findFirst','create','createMany','update','updateMany','delete','deleteMany','upsert'])prisma[model][op]=async(args={})=>{
    calls.push({model,op,args:structuredClone(args)});
    if(faults[model+'.'+op])throw new Error('Injected '+model+'.'+op+' failure');
    const rows=db[model].filter(x=>matches(model,x,args.where));
    if(op==='count')return rows.length;
    if(op==='findMany'){
      if(Array.isArray(args.orderBy)){
        // Multi-key orderBy ([{a:'desc'},{b:'asc'}]): first key wins, later keys break ties.
        const keys=args.orderBy.map(o=>Object.entries(o)[0]);
        rows.sort((a,b)=>{for(const[key,dir]of keys){const c=a[key]<b[key]?-1:a[key]>b[key]?1:0;if(c)return dir==='desc'?-c:c;}return 0;});
      }else if(args.orderBy){
        const [[key,dir]]=Object.entries(args.orderBy);
        rows.sort((a,b)=>a[key]<b[key]?-1:a[key]>b[key]?1:0);
        if(dir==='desc')rows.reverse();
      }
      const sliced=typeof args.take==='number'?rows.slice(0,args.take):rows;
      return sliced.map(x=>project(model,x,args));
    }
    if(op==='findUnique'||op==='findFirst')return project(model,rows[0],args);
    // The unique (user_id, key) on NotificationSent: a second claim fails like Postgres.
    if(op==='create'&&model==='notificationSent'&&db.notificationSent.some(x=>x.user_id===args.data.user_id&&x.key===args.data.key))throw Object.assign(new Error('Unique constraint failed on the fields: (`user_id`,`key`)'),{code:'P2002'});
    if(op==='create'&&model==='dashboardNote'&&db.dashboardNote.some(x=>x.user_id===args.data.user_id))throw Object.assign(new Error('Unique constraint failed on the fields: (`user_id`)'),{code:'P2002'});
    if(op==='create'&&model==='clientRequest'&&db.clientRequest.some(x=>x.user_id===args.data.user_id&&x.request_id===args.data.request_id))throw Object.assign(new Error('Unique constraint failed on the fields: (`user_id`,`request_id`)'),{code:'P2002'});
    if(op==='create'||op==='createMany'||(op==='upsert'&&!rows.length)) {
      const data=op==='upsert'?args.create:args.data;
      const created=(Array.isArray(data)?data:[data]).map(x=>({id:randomUUID(),...(model==='inventory'?{status:'PURCHASED',created_at:new Date(),refunded_amount:0,refunded_qty:0}:{}),...(model==='sales'?{refunded_amount:0,refunded_qty:0}:{}),...(model==='refund'?{quantity:0,created_at:new Date()}:{}),...(model==='activityLog'?{source:'web',reverts_id:null,undone_at:null,undone_by:null,created_at:new Date()}:{}),...(model==='authAttemptBucket'?{count:1}:{}),...(model==='expense'?{tax_version:0}:{}),...(model==='clientRequest'?{result:null,created_at:new Date()}:{}),...(model==='todoState'?{created_at:new Date(),updated_at:new Date()}:{}),...(model==='pushSubscription'?{created_at:new Date(),last_success_at:null,device:null}:{}),...(model==='follow'||model==='followBlock'?{created_at:new Date()}:{}),...(model==='friendInvite'?{consumed_at:null,consumed_by_id:null,created_at:new Date()}:{}),...(model==='reminder'?{notes:null,due_time:null,repeat:'none',repeat_from:null,payment_method_id:null,done_at:null,created_at:new Date(),updated_at:new Date()}:{}),...(model==='cardPayment'?{paid_from_id:null,paid_from_label:null,allocation:null,external_id:null,notes:null,created_at:new Date(),updated_at:new Date()}:{}),...(model==='cardBill'?{statement_balance:null,minimum_due:null,statement_close_date:null,notes:null,created_at:new Date(),updated_at:new Date()}:{}),...(model==='attachment'?{label:null,kind:null,created_at:new Date()}:{}),...(model==='transactionNote'?{author:'carl',pinned:false,created_at:new Date(),updated_at:new Date(),deleted_at:null}:{}),...(model==='cashoutReceivedItem'?{verified:false,void:false,paid:false,tracking_numbers:[],sale_id:null,match_state:'unmatched',problem:null,score:null,baseline:false,first_seen_at:new Date(),updated_at:new Date()}:{}),...(model==='cashoutCommitment'?{status:'active',tracking_codes:[],sale_id:null,tracking_submitted_at:null,tracking_error:null,created_at:new Date(),updated_at:new Date()}:{}),...x}));
      db[model].push(...created);return op==='createMany'?{count:created.length}:project(model,created[0],args);
    }
    if(op==='update'||op==='updateMany'||op==='upsert'){
      for(const row of (op==='updateMany'?rows:rows.slice(0,1)))for(const[k,v]of Object.entries(op==='upsert'?args.update:args.data))if(v!==undefined){
        // Numeric even for Decimal columns (passed as strings), like Postgres.
        if(v&&typeof v==='object'&&'increment' in v)row[k]=Math.round((Number(row[k]||0)+Number(v.increment))*100)/100;
        else if(v&&typeof v==='object'&&'decrement' in v)row[k]=Math.round((Number(row[k]||0)-Number(v.decrement))*100)/100;
        else row[k]=v;
      }
      if(model==='transactionNote'||model==='todoState')for(const row of (op==='updateMany'?rows:rows.slice(0,1)))row.updated_at=new Date(); // @updatedAt
      return op==='updateMany'?{count:rows.length}:project(model,rows[0],args);
    }
    db[model]=db[model].filter(x=>!rows.includes(x));
    if(model==='inventory')db.sales=db.sales.filter(x=>!rows.some(r=>r.id===x.inventory_id));
    // ON DELETE CASCADE for refunds of a deleted purchase or sale.
    if(model==='inventory'||model==='sales')db.refund=db.refund.filter(x=>x.inventory_id?db.inventory.some(i=>i.id===x.inventory_id):db.sales.some(sale=>sale.id===x.sale_id));
    return op==='deleteMany'?{count:rows.length}:rows[0];
  };
}
prisma.$queryRaw=async()=>[]; // Row locks mean nothing in this in-memory db.
prisma.$executeRaw=async()=>0; // Nor do advisory locks: transactions here already run one at a time.
let transactionTail=Promise.resolve();
prisma.$transaction=async fn=>{
  if(typeof fn!=='function')return Promise.all(fn);
  // Real Postgres transactions are isolated; this in-memory db is a single shared
  // object, so concurrent transactions must run strictly one at a time — otherwise
  // one transaction's rollback can clobber another's already-committed changes.
  const previous=transactionTail;
  let release;
  transactionTail=new Promise(resolve=>{release=resolve;});
  await previous;
  const snapshot=structuredClone(db);
  try{return await fn(prisma);}catch(error){db=snapshot;throw error;}finally{release();}
};
require.cache[requireApi.resolve('./prisma.js')]={id:requireApi.resolve('./prisma.js'),filename:requireApi.resolve('./prisma.js'),loaded:true,exports:prisma};
requireApi('cloudinary').v2.uploader.upload=async(data,options)=>{calls.push({model:'cloudinary',op:'upload',options});if(faults['cloudinary.upload'])throw new Error('Injected cloudinary.upload failure');const publicId=options.folder?options.folder+'/'+options.public_id:options.public_id;return {secure_url:'https://example.invalid/qa-receipt-'+options.public_id+'.png',public_id:publicId,resource_type:'image',format:'png',type:options.type||'upload'};}; // Like Cloudinary: the folder is part of the public_id.
requireApi('cloudinary').v2.uploader.destroy=async(publicId,options)=>{calls.push({model:'cloudinary',op:'destroy',publicId,options});};
function app() {
  const app=express();app.use(express.json());
  app.use((req,res,next)=>{const unauthenticated=req.headers['x-qa-unauthenticated']==='true';req.user=unauthenticated?null:db.user[0];req.apiKeyId=unauthenticated?null:'qa-api-key';req.isAuthenticated=()=>!unauthenticated;next();});
  app.get('/auth/me',(req,res)=>res.json(db.user[0]));
  app.use('/api/schedule-c', requireApi('./routes/scheduleC'));
  app.use('/api/tax', requireApi('./routes/tax'));
  app.use('/mcp', requireApi('./routes/mcp.js'));
  const { verifySyncSecret, runScheduledSync } = requireApi('./services/cashouts/syncScheduler');
  app.post('/internal/notifications/run', async (req, res) => {
    const { verifyRunSecret, runNotifications } = requireApi('./services/notificationRun');
    const verify = verifyRunSecret(req.get('Authorization'));
    if (!verify.ok) return res.status(verify.status || 401).json({ error: verify.message });
    try { res.json(await runNotifications(req.body?.now ? { now: new Date(req.body.now) } : {})); } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.post('/internal/cashouts/sync', async (req, res) => {
    const authHeader = req.get('Authorization');
    const verify = verifySyncSecret(authHeader);
    if (!verify.ok) return res.status(verify.status || 401).json({ error: verify.message });
    try {
      const summary = await runScheduledSync();
      if (summary.status === 'locked') return res.status(409).json(summary);
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  for(const [url,file]of Object.entries({'inventory':'inventory','sales':'sales','platforms':'platforms','payment-methods':'paymentMethods','card-catalog':'cardCatalog','accounts':'accounts','analytics':'analytics','creditcard':'creditcard','expenses':'expenses','recurring-expenses':'recurringExpenses','receipts':'receipts','goals':'goals','calendar-events':'calendarEvents','product-notes':'productNotes','transaction-notes':'transactionNotes','refunds':'refunds','preferences':'preferences','buyers':'buyers','invoices':'invoices','api-keys':'apiKeys','cashouts':'cashouts','data-reset':'dataReset','activity':'activity','automation':'automation','todos':'todos','reminders':'reminders','push':'push','error-reports':'errorReports','dashboard-note':'dashboardNote','friends':'friends'}))app.use('/api/'+url,requireApi('./routes/'+file+'.js'));
  app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.message}));
  return app;
}
// Friends for the fixture website (/friends, /friends/maya): the QA user
// follows Maya (who shares everything) and Maya follows back. Kept out of
// reset() so the API tests that share it keep their exact rows.
function seedFriends() {
  const day=86400000, ago=(days)=>new Date(Date.now()-days*day);
  const vendor='99999999-9999-4999-8999-999999999991', market='99999999-9999-4999-8999-999999999992';
  Object.assign(db.user[0],{handle:'qa.fixture',display_name:'QA Fixture'});
  db.user.push({id:ids.other,username:'QA other user',handle:'maya',display_name:'Maya Chen',tutorial_seen:true});
  db.platform.push({id:vendor,user_id:ids.other,name:'Target',type:'Vendor',fee_pct:0},{id:market,user_id:ids.other,name:'eBay',type:'Marketplace',fee_pct:13,notes:'PRIVATE'});
  const settings=(user_id,profit)=>({user_id,default_buys:true,default_sales:true,default_profit:profit,buy_delay_minutes:0,paused:false,updated_at:ago(30)});
  db.friendSettings.push(settings(ids.user,false),settings(ids.other,true));
  db.follow.push({id:randomUUID(),follower_id:ids.user,followee_id:ids.other,share_buys:true,share_sales:true,share_profit:true,created_at:ago(30)},
    {id:randomUUID(),follower_id:ids.other,followee_id:ids.user,share_buys:true,share_sales:true,share_profit:false,created_at:ago(29)});
  const buys=[['Pokemon Prismatic Evolutions Elite Trainer Box',6,54.99,1],['LEGO Icons Orchid with a long name that has to wrap on a small phone screen',2,49.99,3],['Nintendo Switch 2',1,449.99,12]];
  for(const [product_name,qty,cost,days] of buys)db.inventory.push({id:randomUUID(),user_id:ids.other,product_name,vendor_id:vendor,payment_method_id:null,unit_purchase_cost:cost,qty_purchased:qty,qty_on_hand:qty,sales_tax:0,shipping_cost_inbound:0,fees:0,gift_card_amount:0,cashback_earned:0,status:'PURCHASED',category:'Collectibles',purchase_date:ago(days),created_at:ago(days),tracking_number:'PRIVATE-TRACKING',receipt_url:null,notes:'PRIVATE',tax_exempt:false,refunded_amount:0,refunded_qty:0});
  const sold=db.inventory.find(x=>x.user_id===ids.other&&x.qty_purchased===6);
  sold.qty_on_hand=2;
  db.sales.push({id:randomUUID(),inventory_id:sold.id,platform_id:market,buyer_id:null,quantity:4,unit_price:89.99,commission_fee:46.79,sale_shipping:0,sale_tax_collected:0,taxable:false,customer_tax_exempt:false,status:'SOLD',sale_date:ago(0.25),payout_date:null,paid_at:null,paid_amount:null,paid_reference:'PRIVATE',payout_account:null,payout_short_amount:null,refunded_amount:0,refunded_qty:0});
  seedMorePeople(ago);
  seedFriendHistory(ago);
}

// Five more people the QA user doesn't follow yet, each sharing differently,
// so following them by username shows every case: all shared, buys only with
// a 1-hour delay, sales only, paused, and nothing shared. Jordan and Riley
// already follow the QA user, so Sharing lists three followers.
// Six weeks of buys and sales for the fake friends, so People, Feed and
// Board have something to show. Products overlap between friends on purpose,
// and one of Maya's sales is a loss. The signed-in fixture user gets two buys
// of products friends bought too, so a friend's page has "You both bought".
function seedFriendHistory(ago){
  const catalog=[
    ['Pokemon 151 Booster Bundle',26.99,44.99],['Pokemon Prismatic Evolutions Elite Trainer Box',54.99,89.99],
    ['Apple AirPods Pro 2',169,219],['Nintendo Switch 2',449.99,529],['PlayStation 5 Slim Digital',399,489],
    ['LEGO Icons Rivendell 10316',419.99,559],['Ninja CREAMi Deluxe',179.99,239],['Stanley Quencher 40oz',45,65],
    ['Dyson Airwrap',499.99,599],['Meta Quest 3S 128GB',249,299],['Lululemon Everywhere Belt Bag',38,62],['KitchenAid Stand Mixer',279.99,349.99],
  ];
  // [handle, product, qty bought, days ago bought, store, qty sold, days ago sold, sold for (catalog price if left out)]
  const history=[
    ['maya',0,12,2,'Walmart',8,1],['maya',4,4,6,'Target',3,3],['maya',2,6,9,'Costco',5,5],['maya',5,2,15,'Walmart',2,11],
    ['maya',9,3,19,'Target',3,16],['maya',8,1,7,'Target',1,4,449],['maya',1,10,26,'Target',10,21],['maya',6,4,33,'Costco',4,28],['maya',3,2,41,'Target',2,37],
    ['jordan',0,8,1,'Walmart',4,0.5],['jordan',4,3,4,'Walmart',2,2],['jordan',7,20,8,'Target',14,6],['jordan',10,12,12,'Lululemon',9,9],
    ['jordan',6,5,17,'Costco',4,13],['jordan',1,6,24,'Walmart',6,20],['jordan',2,4,35,'Walmart',4,30],
    ['devpatel',0,6,3,'Target'],['devpatel',9,4,7,'Best Buy',3,4],['devpatel',4,2,13,'Best Buy',2,10],['devpatel',2,3,22,'Amazon',2,18],['devpatel',3,2,30,'Best Buy',2,25],
    ['samflips',8,2,4,'Costco',2,1],['samflips',11,3,9,'Costco',3,5],['samflips',6,4,16,'Costco',4,12],['samflips',5,2,27,'Walmart',1,22],['samflips',2,5,34,'Costco',5,29],
    ['alexkim',0,6,2,'Target',3,1],['alexkim',7,10,10,'Target',8,7],
    ['riley',4,2,5,'GameStop',1,3],
  ];
  let n=0;
  const store=(user_id,name)=>{
    let row=db.platform.find(x=>x.user_id===user_id&&x.type==='Vendor'&&x.name===name);
    if(!row){row={id:`bbbbbbbb-0000-4000-8000-${String(++n).padStart(12,'0')}`,user_id,name,type:'Vendor',fee_pct:0};db.platform.push(row);}
    return row.id;
  };
  for(const [handle,item,qty,boughtDays,storeName,soldQty,soldDays,soldFor] of history){
    const user_id=db.user.find(u=>u.handle===handle).id;
    const market=db.platform.find(x=>x.user_id===user_id&&x.type==='Marketplace'&&x.name==='eBay').id;
    const [product_name,cost,listPrice]=catalog[item];
    const price=soldFor??listPrice;
    const inv={id:randomUUID(),user_id,product_name,vendor_id:store(user_id,storeName),payment_method_id:null,unit_purchase_cost:cost,qty_purchased:qty,qty_on_hand:qty-(soldQty||0),sales_tax:0,shipping_cost_inbound:0,fees:0,gift_card_amount:0,cashback_earned:0,status:'PURCHASED',category:'Electronics',purchase_date:ago(boughtDays),created_at:ago(boughtDays),tracking_number:'PRIVATE-TRACKING',receipt_url:null,notes:'PRIVATE',tax_exempt:false,refunded_amount:0,refunded_qty:0};
    db.inventory.push(inv);
    if(soldQty)db.sales.push({id:randomUUID(),inventory_id:inv.id,platform_id:market,buyer_id:null,quantity:soldQty,unit_price:price,commission_fee:Math.round(soldQty*price*13)/100,sale_shipping:0,sale_tax_collected:0,taxable:false,customer_tax_exempt:false,status:'SOLD',sale_date:ago(soldDays),payout_date:null,paid_at:null,paid_amount:null,paid_reference:'PRIVATE',payout_account:null,payout_short_amount:null,refunded_amount:0,refunded_qty:0});
  }  for(const [product_name,qty,cost,days] of [['Pokemon 151 Booster Bundle',4,24.99,2],['Apple AirPods Pro 2',1,179,8]]){
    db.inventory.push({id:randomUUID(),user_id:ids.user,product_name,vendor_id:ids.vendor,payment_method_id:null,unit_purchase_cost:cost,qty_purchased:qty,qty_on_hand:qty,sales_tax:0,shipping_cost_inbound:0,fees:0,gift_card_amount:0,cashback_earned:0,status:'PURCHASED',category:'Collectibles',purchase_date:ago(days),created_at:ago(days),tracking_number:null,receipt_url:null,tax_exempt:false,refunded_amount:0,refunded_qty:0});
  }
}
function seedMorePeople(ago){
  const hex=(n)=>String(n).padStart(12,'0');
  const buy=(user_id,vendor_id,product_name,qty,cost,days)=>{
    const row={id:randomUUID(),user_id,product_name,vendor_id,payment_method_id:null,unit_purchase_cost:cost,qty_purchased:qty,qty_on_hand:qty,sales_tax:0,shipping_cost_inbound:0,fees:0,gift_card_amount:0,cashback_earned:0,status:'PURCHASED',category:'Electronics',purchase_date:ago(days),created_at:ago(days),tracking_number:'PRIVATE-TRACKING',receipt_url:null,notes:'PRIVATE',tax_exempt:false,refunded_amount:0,refunded_qty:0};
    db.inventory.push(row);
    return row;
  };
  const sell=(inv,platform_id,quantity,unit_price,commission_fee,days)=>{
    inv.qty_on_hand-=quantity;
    db.sales.push({id:randomUUID(),inventory_id:inv.id,platform_id,buyer_id:null,quantity,unit_price,commission_fee,sale_shipping:0,sale_tax_collected:0,taxable:false,customer_tax_exempt:false,status:'SOLD',sale_date:ago(days),payout_date:null,paid_at:null,paid_amount:null,paid_reference:'PRIVATE',payout_account:null,payout_short_amount:null,refunded_amount:0,refunded_qty:0});
  };
  const people=[
    {handle:'jordan',name:'Jordan Reyes',store:'Walmart',shares:{buys:true,sales:true,profit:true},followsYou:true,stock:[['Pokemon 151 Booster Bundle',10,26.99,2,[6,44.99,35.10,1]],['Apple AirPods Pro 2',3,169,5,[2,219,56.94,3]]]},
    {handle:'devpatel',name:'Dev Patel',store:'Best Buy',shares:{buys:true,sales:false,profit:false},delay:60,stock:[['Nintendo Switch 2 Mario Kart Bundle',2,499.99,4,[1,579.99,75.40,2]],['Steam Deck OLED 1TB',1,649,9],['Meta Quest 3S (logged 20 minutes ago, hidden by the 1-hour delay)',2,299.99,20/1440]]},
    {handle:'samflips',name:'Sam Ortiz',store:'Costco',shares:{buys:false,sales:true,profit:true},stock:[['Dyson Airwrap',2,499.99,14,[2,599,155.74,2]],['KitchenAid Stand Mixer',3,279.99,20,[2,349.99,91,6]]]},
    {handle:'alexkim',name:'Alex Kim',store:'Target',shares:{buys:true,sales:true,profit:false},paused:true,stock:[['Stanley Quencher 40oz',8,45,3,[5,65,42.25,1]]]},
    {handle:'riley',name:'Riley Brooks',store:'GameStop',shares:{buys:false,sales:false,profit:false},followsYou:true,stock:[['PS5 Pro',1,699.99,7]]},
  ];
  people.forEach((p,i)=>{
    const id=`aaaaaaaa-0000-4000-8000-${hex(i+1)}`, vendor=`aaaaaaaa-0000-4000-8000-${hex(101+i)}`, market=`aaaaaaaa-0000-4000-8000-${hex(201+i)}`;
    db.user.push({id,username:`QA friend ${i+1}`,handle:p.handle,display_name:p.name,tutorial_seen:true});
    db.platform.push({id:vendor,user_id:id,name:p.store,type:'Vendor',fee_pct:0},{id:market,user_id:id,name:'eBay',type:'Marketplace',fee_pct:13,notes:'PRIVATE'});
    db.friendSettings.push({user_id:id,default_buys:p.shares.buys,default_sales:p.shares.sales,default_profit:p.shares.profit,buy_delay_minutes:p.delay||0,paused:Boolean(p.paused),updated_at:ago(30)});
    for(const [product,qty,cost,days,sale] of p.stock){
      const inv=buy(id,vendor,product,qty,cost,days);
      if(sale)sell(inv,market,...sale);
    }
    if(p.followsYou)db.follow.push({id:randomUUID(),follower_id:id,followee_id:ids.user,share_buys:true,share_sales:true,share_profit:false,created_at:ago(10+i)});
  });
}
module.exports={app,reset,seedFriends,ids,prisma,get db(){return db;},get calls(){return calls;},get faults(){return faults;}};
if(require.main===module)(async()=>{
  const {pathToFileURL}=require('node:url');
  const {createServer}=await import(pathToFileURL(path.resolve(__dirname,'../profit-tracker-app/node_modules/vite/dist/node/index.js')));
  // Empty API base and Sentry DSNs prevent accidental calls to production services.
  process.env.VITE_API_URL='';process.env.VITE_SENTRY_DSN='';
  seedFriends();
  const server=app();
  // A second fixture site also needs its own live-reload port (QA_HMR_PORT);
  // sharing one makes both pages reload themselves over and over.
  const hmr=process.env.QA_HMR_PORT?{hmr:{port:Number(process.env.QA_HMR_PORT)}}:{};
  const vite=await createServer({root:path.resolve(__dirname,'../profit-tracker-app'),server:{middlewareMode:true,...hmr},appType:'spa'});
  server.use(vite.middlewares);
  // QA_PORT lets two worktrees run their fixture sites side by side.
  const port=Number(process.env.QA_PORT)||4175;
  server.listen(port,'127.0.0.1',()=>console.log(`QA fixture website http://127.0.0.1:${port} (in-memory only)`));
})();
