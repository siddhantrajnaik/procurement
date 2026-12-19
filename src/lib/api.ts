import { INVOICE_BUCKET, QUOTATION_BUCKET, VENDOR_PHOTO_BUCKET, supabase } from './supabase';
import { compressImage } from './compress';
import { addDaysISO, addMonthsISO, todayISO } from './format';
import {
  Activity,
  BookableItem,
  Booking,
  Comment,
  Delivery,
  Equipment,
  EquipmentIssue,
  EquipmentStatus,
  InventoryItem,
  InventoryLogEntry,
  IssueResponse,
  IssueStatus,
  LabList,
  ListColumn,
  ListItem,
  LostFoundItem,
  LostFoundResponse,
  LostFoundStatus,
  MaintenanceLog,
  EquipmentUsage,
  ConsumableLoan,
  NewUsageInput,
  NewLoanInput,
  NewBookableItemInput,
  NewBookingInput,
  NewEquipmentInput,
  NewInventoryItemInput,
  NewIssueInput,
  NewListInput,
  NewListItemInput,
  NewLostFoundInput,
  NewMaintenanceInput,
  NewPurchaseInput,
  NewQuotationInput,
  NewVendorInput,
  VendorSubmission,
  VendorSubmissionStatus,
  NotebookPage,
  DriveLink,
  NewPIReminderInput,
  PIReminder,
  Purchase,
  PurchaseStatus,
  QuickLink,
  Quotation,
  ReminderRecurrence,
  Sample,
  SampleBox,
  SampleCheckout,
  SampleLogEntry,
  User,
  Vendor,
} from '../types';

/** Quotes above this rupee amount need the PI to sign off before a PO is raised. */
export const PI_APPROVAL_THRESHOLD = 25_000;

const PROFILE_FIELDS = 'id, handle, name, role, accent, email, department, birthday';

const PURCHASE_CORE_SELECT = `
  id, title, description, quantity, category, priority, status, preferred_company,
  catalog_number, vendor_visible, vendor_photo_path,
  requires_pi_approval, pi_approved, created_at, updated_at,
  requester:profiles!purchases_requested_by_fkey(${PROFILE_FIELDS}),
  assignee:profiles!purchases_assigned_to_fkey(${PROFILE_FIELDS}),
  quotations(
    id, purchase_id, vendor, price, currency, notes, file_path, file_name, file_size,
    is_approved, is_recommended, created_at,
    uploader:profiles!quotations_uploaded_by_fkey(${PROFILE_FIELDS})
  ),
  comments(
    id, purchase_id, body, created_at,
    author:profiles!comments_author_id_fkey(${PROFILE_FIELDS})
  )
`;

const DELIVERY_FIELDS = `,
  deliveries(
    id, purchase_id, quantity_received, notes, created_at,
    receiver:profiles!deliveries_received_by_fkey(${PROFILE_FIELDS})
  )
`;

const PURCHASE_INVOICE_FIELDS = `
  invoice_path, invoice_name, invoice_size, invoice_uploaded_at,
  invoice_uploader:profiles!purchases_invoice_uploaded_by_fkey(${PROFILE_FIELDS}),
`;

/**
 * Whether an error means "the schema does not have that" rather than "the
 * request never arrived".
 *
 * Each of the latches below drops a field permanently for the rest of the page
 * session, so what trips them matters. PostgREST names the shape it could not
 * find: `42703` for a column Postgres does not have, `PGRST200` for an embedded
 * relationship it cannot resolve, `PGRST204` when its schema cache rejects a
 * write payload first. A failed fetch — offline, DNS, a sleeping tab — arrives
 * as a bare `{ message: 'TypeError: Failed to fetch' }` with no code at all.
 *
 * The latches used to test `result.error` alone, which cannot tell those apart,
 * so one bad moment on lab wifi permanently convinced the app that a migration
 * had never been run. The failure mode of being too strict here is that a latch
 * never fires — which is the correct behaviour on any database where the
 * migrations have in fact been applied.
 */
function isMissingSchemaError(error: { code?: string } | null): boolean {
  return error?.code === '42703' || error?.code === 'PGRST200' || error?.code === 'PGRST204';
}

/**
 * Migration 0006 adds the invoice columns, 0020 adds the deliveries table.
 * Until each has been run its fields don't exist and selecting them would 400
 * the whole feed — so the first failure latches the flag and every later query
 * drops the missing fields.
 */
let invoiceColumnsAvailable = true;
let deliveriesAvailable = true;

function purchaseSelect(): string {
  let select = invoiceColumnsAvailable
    ? PURCHASE_INVOICE_FIELDS + PURCHASE_CORE_SELECT
    : PURCHASE_CORE_SELECT;
  if (deliveriesAvailable) select += DELIVERY_FIELDS;
  return select;
}

const ACTIVITY_SELECT = `
  id, purchase_id, purchase_title, type, details, created_at,
  actor:profiles!activities_actor_id_fkey(${PROFILE_FIELDS})
`;

// PostgREST returns embedded one-to-one relations as an object, but the generated
// types widen them to arrays in some versions — normalise to a single row.
function one<T>(value: T | T[] | null): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function toUser(row: any): User | null {
  const r = one<any>(row);
  if (!r) return null;
  return {
    id: r.id,
    handle: r.handle,
    name: r.name,
    role: r.role,
    accent: r.accent,
    email: r.email,
    department: r.department,
    birthday: r.birthday ?? null,
    leftAt: r.left_at ?? null,
  };
}

function toQuotation(row: any): Quotation {
  return {
    id: row.id,
    purchaseId: row.purchase_id,
    vendor: row.vendor,
    price: Number(row.price),
    currency: row.currency,
    notes: row.notes,
    filePath: row.file_path,
    fileName: row.file_name,
    fileSize: row.file_size,
    isApproved: row.is_approved,
    isRecommended: row.is_recommended,
    uploadedBy: toUser(row.uploader),
    createdAt: row.created_at,
  };
}

function toComment(row: any): Comment {
  return {
    id: row.id,
    purchaseId: row.purchase_id,
    author: toUser(row.author),
    body: row.body,
    createdAt: row.created_at,
  };
}

function toDelivery(row: any): Delivery {
  return {
    id: row.id,
    purchaseId: row.purchase_id,
    quantityReceived: row.quantity_received,
    notes: row.notes ?? '',
    receivedBy: toUser(row.receiver),
    createdAt: row.created_at,
  };
}

function toPurchase(row: any): Purchase {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    quantity: row.quantity,
    category: row.category,
    priority: row.priority,
    status: row.status,
    preferredCompany: row.preferred_company,
    catalogNumber: row.catalog_number ?? null,
    vendorVisible: row.vendor_visible ?? false,
    vendorPhotoPath: row.vendor_photo_path ?? null,
    requestedBy: toUser(row.requester),
    assignedTo: toUser(row.assignee),
    requiresPiApproval: row.requires_pi_approval,
    piApproved: row.pi_approved,
    invoicePath: row.invoice_path ?? null,
    invoiceName: row.invoice_name ?? null,
    invoiceSize: row.invoice_size != null ? Number(row.invoice_size) : null,
    invoiceUploadedBy: toUser(row.invoice_uploader),
    invoiceUploadedAt: row.invoice_uploaded_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    quotations: dedupById((row.quotations ?? []).map(toQuotation)),
    comments: dedupById((row.comments ?? []).map(toComment)),
    deliveries: dedupById((row.deliveries ?? []).map(toDelivery)),
  };
}

function toActivity(row: any): Activity {
  return {
    id: row.id,
    purchaseId: row.purchase_id,
    purchaseTitle: row.purchase_title,
    actor: toUser(row.actor),
    type: row.type,
    details: row.details,
    createdAt: row.created_at,
  };
}

function dedupById<T extends { id: string }>(arr: T[]): T[] {
  const seen = new Set<string>();
  return arr.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function unwrap<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}

// ------------------------------------------------------------------ reads

// Migration 0038 adds profiles.left_at; until it is run, read profiles without it.
let leftAtAvailable = true;

export async function fetchUsers(): Promise<User[]> {
  let result: { data: unknown[] | null; error: { message: string; code?: string } | null } = leftAtAvailable
    ? await supabase.from('profiles').select('id, handle, name, role, accent, email, department, birthday, left_at').order('name', { ascending: true })
    : await supabase.from('profiles').select(PROFILE_FIELDS).order('name', { ascending: true });
  if (leftAtAvailable && isMissingSchemaError(result.error)) {
    leftAtAvailable = false;
    result = await supabase.from('profiles').select(PROFILE_FIELDS).order('name', { ascending: true });
  }
  const data = unwrap(result);
  return (data as any[]).map((r) => toUser(r)!).filter(Boolean);
}

export async function fetchPurchases(): Promise<Purchase[]> {
  const query = () => {
    let q = supabase
      .from('purchases')
      .select(purchaseSelect())
      .order('created_at', { ascending: false })
      .order('created_at', { referencedTable: 'quotations', ascending: false })
      .order('created_at', { referencedTable: 'comments', ascending: true });
    if (deliveriesAvailable) {
      q = q.order('created_at', { referencedTable: 'deliveries', ascending: true });
    }
    return q;
  };

  let result = await query();

  if (invoiceColumnsAvailable && isMissingSchemaError(result.error)) {
    invoiceColumnsAvailable = false;
    result = await query();
  }

  if (deliveriesAvailable && isMissingSchemaError(result.error)) {
    deliveriesAvailable = false;
    result = await query();
  }

  return (unwrap(result) as any[]).map(toPurchase);
}

export async function fetchActivities(limit = 60): Promise<Activity[]> {
  const data = unwrap(
    await supabase
      .from('activities')
      .select(ACTIVITY_SELECT)
      .order('created_at', { ascending: false })
      .limit(limit)
  );
  return (data as any[]).map(toActivity);
}


export async function updateBirthday(userId: string, birthday: string | null): Promise<void> {
  unwrap(
    await supabase.from('profiles').update({ birthday }).eq('id', userId)
  );
}

// ------------------------------------------------------------------ writes

async function logActivity(
  purchaseId: string,
  purchaseTitle: string,
  actorId: string,
  type: Activity['type'],
  details: string
): Promise<void> {
  const { error } = await supabase.from('activities').insert({
    purchase_id: purchaseId,
    purchase_title: purchaseTitle,
    actor_id: actorId,
    type,
    details,
  });
  // An audit-log write failing should not roll back the user's actual action.
  if (error) console.error('Failed to record activity:', error.message);
}

export async function createPurchase(input: NewPurchaseInput, actor: User): Promise<Purchase> {
  const inserted = unwrap(
    await supabase
      .from('purchases')
      .insert({
        title: input.title,
        description: input.description,
        quantity: input.quantity,
        category: input.category,
        priority: input.priority,
        preferred_company: input.preferredCompany || null,
        catalog_number: input.catalogNumber || null,
        vendor_visible: input.vendorVisible ?? false,
        requested_by: actor.id,
      })
      .select(purchaseSelect())
      .single()
  );

  const purchase = toPurchase(inserted);
  await logActivity(purchase.id, purchase.title, actor.id, 'created', 'raised a new purchase request');
  return purchase;
}

export async function updatePurchaseStatus(
  purchase: Purchase,
  status: PurchaseStatus,
  actor: User
): Promise<void> {
  unwrap(await supabase.from('purchases').update({ status }).eq('id', purchase.id).select('id'));
  if (status !== 'waiting' && status !== 'quotes') await dropVendorPhoto(purchase.id);
  await logActivity(
    purchase.id,
    purchase.title,
    actor.id,
    'status_changed',
    `moved the request to ${STATUS_LABELS[status]}`
  );
}

export async function recordDelivery(
  purchase: Purchase,
  quantityReceived: string,
  notes: string,
  isFinal: boolean,
  actor: User
): Promise<void> {
  unwrap(
    await supabase.from('deliveries').insert({
      purchase_id: purchase.id,
      quantity_received: quantityReceived,
      notes: notes || '',
      received_by: actor.id,
    }).select('id')
  );
  const nextStatus: PurchaseStatus = isFinal ? 'delivered' : 'partial';
  unwrap(
    await supabase.from('purchases').update({ status: nextStatus }).eq('id', purchase.id).select('id')
  );
  await dropVendorPhoto(purchase.id);
  const detail = isFinal
    ? `received ${quantityReceived} — delivery complete`
    : `received ${quantityReceived} — more pending`;
  await logActivity(purchase.id, purchase.title, actor.id, 'status_changed', detail);
}

export async function updatePurchaseFields(
  purchaseId: string,
  updates: Partial<NewPurchaseInput>
): Promise<void> {
  const row: Record<string, unknown> = {};
  if (updates.title !== undefined) row.title = updates.title;
  if (updates.description !== undefined) row.description = updates.description;
  if (updates.quantity !== undefined) row.quantity = updates.quantity;
  if (updates.category !== undefined) row.category = updates.category;
  if (updates.priority !== undefined) row.priority = updates.priority;
  if (updates.preferredCompany !== undefined) row.preferred_company = updates.preferredCompany || null;
  if (updates.catalogNumber !== undefined) row.catalog_number = updates.catalogNumber || null;
  if (updates.vendorVisible !== undefined) row.vendor_visible = updates.vendorVisible;
  unwrap(
    await supabase.from('purchases').update(row).eq('id', purchaseId).select('id')
  );
  if (updates.vendorVisible === false) await dropVendorPhoto(purchaseId);
}

// ---------------------------------------------------------------- vendor photo

const VENDOR_PHOTO_OPTIONS = { maxDimension: 1280, targetBytes: 300 * 1024 };
const PHOTO_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/**
 * Sets (or replaces) the one photo vendors see for a request. Photos are small,
 * private, and removed by the vendor-board function once the request is ordered,
 * un-listed, or 30 days old; this just makes the common cases immediate.
 */
export async function uploadVendorPhoto(purchaseId: string, file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a photo (JPEG, PNG or WebP).');
  const { file: small } = await compressImage(file, VENDOR_PHOTO_OPTIONS);
  const ext = PHOTO_EXT[small.type];
  if (!ext) throw new Error('That photo type is not supported. Use JPEG, PNG or WebP.');
  if (small.size > 2 * 1024 * 1024) throw new Error('That photo is too large even after shrinking it.');

  const path = `${purchaseId}/${crypto.randomUUID()}.${ext}`;
  const { error: uploadError } = await supabase.storage
    .from(VENDOR_PHOTO_BUCKET)
    .upload(path, small, { contentType: small.type, upsert: false });
  if (uploadError) throw new Error(`Upload failed: ${uploadError.message}`);

  const { data: before } = await supabase.from('purchases').select('vendor_photo_path').eq('id', purchaseId).maybeSingle();
  const { error } = await supabase
    .from('purchases')
    .update({ vendor_photo_path: path, vendor_photo_at: new Date().toISOString() })
    .eq('id', purchaseId);
  if (error) {
    await supabase.storage.from(VENDOR_PHOTO_BUCKET).remove([path]);
    throw new Error(error.message);
  }
  const old = before?.vendor_photo_path as string | null | undefined;
  if (old && old !== path) await supabase.storage.from(VENDOR_PHOTO_BUCKET).remove([old]);
  return path;
}

/** Removes the photo file and clears the request's link to it. Never throws: it is housekeeping. */
export async function dropVendorPhoto(purchaseId: string): Promise<void> {
  try {
    const { data } = await supabase.from('purchases').select('vendor_photo_path').eq('id', purchaseId).maybeSingle();
    const path = data?.vendor_photo_path as string | null | undefined;
    if (!path) return;
    await supabase.from('purchases').update({ vendor_photo_path: null, vendor_photo_at: null }).eq('id', purchaseId);
    await supabase.storage.from(VENDOR_PHOTO_BUCKET).remove([path]);
  } catch {
    /* the nightly cleanup catches anything missed */
  }
}

/** A short-lived link so a lab member can see the photo that is attached. */
export async function vendorPhotoPreviewUrl(path: string): Promise<string | null> {
  const { data } = await supabase.storage.from(VENDOR_PHOTO_BUCKET).createSignedUrl(path, 600);
  return data?.signedUrl ?? null;
}

export async function deletePurchase(purchaseId: string): Promise<void> {
  // Read the attachment paths first. Deleting a purchase cascades its quotations
  // away with it, so once the row is gone nothing is left to say which objects in
  // storage belonged to it — they would sit in the bucket forever, unreachable.
  const { data: doomed } = await supabase
    .from('purchases')
    .select('invoice_path, vendor_photo_path, quotations(file_path)')
    .eq('id', purchaseId)
    .maybeSingle<{ invoice_path: string | null; vendor_photo_path: string | null; quotations: { file_path: string | null }[] }>();

  const { error } = await supabase.from('purchases').delete().eq('id', purchaseId);
  if (error) throw new Error(error.message);

  // Row first, files second: the purchase is already gone, so a failed cleanup
  // costs one orphaned object. The other order risks leaving a live purchase
  // pointing at an invoice that no longer exists, which is the worse failure.
  if (!doomed) return;
  const quotationFiles = (doomed.quotations ?? [])
    .map((q) => q.file_path)
    .filter((p): p is string => !!p);

  try {
    if (doomed.invoice_path) {
      await supabase.storage.from(INVOICE_BUCKET).remove([doomed.invoice_path]);
    }
    if (quotationFiles.length > 0) {
      await supabase.storage.from(QUOTATION_BUCKET).remove(quotationFiles);
    }
    if (doomed.vendor_photo_path) {
      await supabase.storage.from(VENDOR_PHOTO_BUCKET).remove([doomed.vendor_photo_path]);
    }
  } catch {
    /* The delete itself succeeded — never fail it over a cleanup that didn't. */
  }
}

export async function addComment(purchase: Purchase, body: string, actor: User): Promise<void> {
  unwrap(
    await supabase
      .from('comments')
      .insert({ purchase_id: purchase.id, author_id: actor.id, body })
      .select('id')
  );
  await logActivity(purchase.id, purchase.title, actor.id, 'comment_added', 'replied in the thread');
}

export async function approvePi(purchase: Purchase, actor: User): Promise<void> {
  unwrap(
    await supabase.from('purchases').update({ pi_approved: true }).eq('id', purchase.id).select('id')
  );
  await logActivity(purchase.id, purchase.title, actor.id, 'pi_approved', 'approved the expenditure');
}

export async function selectQuotation(
  purchase: Purchase,
  quotation: Quotation,
  actor: User
): Promise<void> {
  // The partial unique index allows only one approved quote per purchase, so the
  // others must be cleared before the new one is set.
  unwrap(
    await supabase
      .from('quotations')
      .update({ is_approved: false })
      .eq('purchase_id', purchase.id)
      .neq('id', quotation.id)
      .select('id')
  );
  unwrap(
    await supabase.from('quotations').update({ is_approved: true }).eq('id', quotation.id).select('id')
  );
  unwrap(
    await supabase.from('purchases').update({ status: 'ordered' }).eq('id', purchase.id).select('id')
  );
  await dropVendorPhoto(purchase.id);

  await logActivity(
    purchase.id,
    purchase.title,
    actor.id,
    'status_changed',
    `selected ${quotation.vendor} for the purchase order`
  );
}

export async function addQuotation(
  purchase: Purchase,
  input: NewQuotationInput,
  actor: User
): Promise<void> {
  const { error } = await supabase.from('quotations').insert({
    purchase_id: purchase.id,
    vendor: input.vendor,
    price: input.price,
    notes: input.notes || null,
    uploaded_by: actor.id,
  });

  if (error) throw new Error(error.message);

  if (purchase.status === 'waiting') {
    await supabase.from('purchases').update({ status: 'quotes' }).eq('id', purchase.id);
  }
  if (input.price > PI_APPROVAL_THRESHOLD && !purchase.requiresPiApproval) {
    await supabase.from('purchases').update({ requires_pi_approval: true }).eq('id', purchase.id);
  }

  await logActivity(
    purchase.id,
    purchase.title,
    actor.id,
    'quote_added',
    `recorded a quotation from ${input.vendor} (₹${input.price.toLocaleString('en-IN')})`
  );
}

export async function updateQuotation(
  purchase: Purchase,
  quotationId: string,
  updates: { vendor: string; price: number; notes?: string },
  actor: User
): Promise<void> {
  unwrap(
    await supabase
      .from('quotations')
      .update({
        vendor: updates.vendor,
        price: updates.price,
        notes: updates.notes || null,
      })
      .eq('id', quotationId)
      .select('id')
  );

  await logActivity(
    purchase.id,
    purchase.title,
    actor.id,
    'quote_added',
    `updated quotation from ${updates.vendor} (₹${updates.price.toLocaleString('en-IN')})`
  );
}

export async function deleteQuotation(
  purchase: Purchase,
  quotation: Quotation,
  actor: User
): Promise<void> {
  unwrap(
    await supabase.from('quotations').delete().eq('id', quotation.id)
  );

  await logActivity(
    purchase.id,
    purchase.title,
    actor.id,
    'quote_added',
    `removed quotation from ${quotation.vendor}`
  );
}

/** Signed URLs expire, so they're minted on demand rather than stored. */
export async function getQuotationFileUrl(filePath: string): Promise<string> {
  const data = unwrap(
    await supabase.storage.from(QUOTATION_BUCKET).createSignedUrl(filePath, 60 * 10)
  );
  return (data as { signedUrl: string }).signedUrl;
}

// ------------------------------------------------------------------ invoices

/** Images are compressed by the caller before they reach this. */
export async function uploadInvoice(
  purchase: Purchase,
  file: File,
  actor: User
): Promise<void> {
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = `${purchase.id}/${crypto.randomUUID()}-${safeName}`;

  const { error: uploadError } = await supabase.storage
    .from(INVOICE_BUCKET)
    .upload(filePath, file, { contentType: file.type, upsert: false });
  if (uploadError) throw new Error(`Upload failed: ${uploadError.message}`);

  const { error } = await supabase
    .from('purchases')
    .update({
      invoice_path: filePath,
      invoice_name: file.name,
      invoice_size: file.size,
      invoice_uploaded_by: actor.id,
      invoice_uploaded_at: new Date().toISOString(),
    })
    .eq('id', purchase.id);

  if (error) {
    // Don't leave an orphaned object in the bucket if the row update failed.
    await supabase.storage.from(INVOICE_BUCKET).remove([filePath]);
    throw new Error(error.message);
  }

  // Replacing an invoice leaves the old object behind otherwise.
  if (purchase.invoicePath && purchase.invoicePath !== filePath) {
    await supabase.storage.from(INVOICE_BUCKET).remove([purchase.invoicePath]);
  }

  await logActivity(purchase.id, purchase.title, actor.id, 'comment_added', 'attached the delivery invoice');
}

export async function removeInvoice(purchase: Purchase): Promise<void> {
  if (purchase.invoicePath) {
    await supabase.storage.from(INVOICE_BUCKET).remove([purchase.invoicePath]);
  }
  unwrap(
    await supabase
      .from('purchases')
      .update({
        invoice_path: null,
        invoice_name: null,
        invoice_size: null,
        invoice_uploaded_by: null,
        invoice_uploaded_at: null,
      })
      .eq('id', purchase.id)
      .select('id')
  );
}

export async function getInvoiceFileUrl(filePath: string): Promise<string> {
  const data = unwrap(
    await supabase.storage.from(INVOICE_BUCKET).createSignedUrl(filePath, 60 * 10)
  );
  return (data as { signedUrl: string }).signedUrl;
}

export async function verifyAdminPin(pin: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('verify_admin_pin', { pin });
  if (error) throw new Error(error.message);
  return data === true;
}

const missingFn = (m: string) => /function .* does not exist|could not find the function/i.test(m);

/** Login: this person's own PIN, or the shared lab PIN if they have none (migration 0043). */
export async function verifyUserPin(userId: string, pin: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('verify_user_pin', { p_user: userId, p_pin: pin });
  if (error) {
    if (missingFn(error.message)) return verifyAdminPin(pin); // before 0043 is run: the shared PIN, as before
    throw new Error(error.message);
  }
  return data === true;
}

/** Siddhant sets someone's own 4-digit PIN, or resets it (null) so they use the lab PIN again. */
export async function setMemberPin(actorId: string, actorPin: string, targetId: string, newPin: string | null): Promise<void> {
  const { error } = await supabase.rpc('set_member_pin', { p_actor: actorId, p_pin: actorPin, p_target: targetId, p_new: newPin });
  if (error) throw new Error(missingFn(error.message) ? 'Personal PINs need a one-time database update (migration 0043).' : error.message);
}

/** Siddhant changes the shared lab PIN (for anyone without their own). */
export async function setLabPin(actorId: string, actorPin: string, newPin: string): Promise<void> {
  const { error } = await supabase.rpc('set_lab_pin', { p_actor: actorId, p_pin: actorPin, p_new: newPin });
  if (error) throw new Error(missingFn(error.message) ? 'Personal PINs need a one-time database update (migration 0043).' : error.message);
}

/** Ids of people who have their own PIN (never the PINs themselves). Empty before migration 0043. */
export async function fetchPeopleWithOwnPin(): Promise<Set<string>> {
  const { data, error } = await supabase.rpc('people_with_own_pin');
  if (error) return new Set();
  return new Set(((data ?? []) as (string | { people_with_own_pin: string })[]).map((x) => (typeof x === 'string' ? x : x.people_with_own_pin)));
}

/** Adds a new lab member (migration 0037). The database checks the admin PIN and always makes them a lab member. */
export async function addLabMember(
  pin: string,
  member: { name: string; email?: string; department?: string; accent?: string; admin?: boolean }
): Promise<string> {
  const { data, error } = await supabase.rpc('add_lab_member', {
    pin,
    p_name: member.name,
    p_email: member.email ?? null,
    p_department: member.department ?? 'Structural Biology Lab',
    p_accent: member.accent ?? 'slate',
    p_admin: member.admin ?? false,
  });
  if (error) {
    if (/add_lab_member|function .* does not exist|could not find the function/i.test(error.message)) {
      throw new Error('Adding members needs a one-time database update (migration 0037).');
    }
    throw new Error(error.message);
  }
  return data as string;
}

/** Marks a lab member as having left (or brings them back). Needs the admin PIN and migration 0038. */
export async function setMemberLeft(pin: string, userId: string, left: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_member_left', { pin, p_id: userId, p_left: left });
  if (error) {
    if (/set_member_left|function .* does not exist|could not find the function/i.test(error.message)) {
      throw new Error('Removing members needs a one-time database update (migration 0038).');
    }
    throw new Error(error.message);
  }
}

export const STATUS_LABELS: Record<PurchaseStatus, string> = {
  waiting: 'Waiting for quotes',
  quotes: 'Quotes received',
  ordered: 'Ordered',
  transit: 'In transit',
  partial: 'Partial delivery',
  delivered: 'Delivered',
  closed: 'Closed',
};

// ------------------------------------------------------------------ inventory

const INVENTORY_ITEM_SELECT = `
  id, name, category, quantity, unit, location, low_stock_threshold, expiry_date, notes,
  linked_purchase_id, created_at, updated_at,
  added_by_profile:profiles!inventory_items_added_by_fkey(${PROFILE_FIELDS})
`;

const INVENTORY_LOG_SELECT = `
  id, item_id, item_name, action, quantity_change, old_location, new_location,
  notes, created_at,
  actor:profiles!inventory_log_actor_id_fkey(${PROFILE_FIELDS})
`;

function toInventoryItem(row: any): InventoryItem {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    quantity: Number(row.quantity),
    unit: row.unit,
    location: row.location,
    lowStockThreshold: row.low_stock_threshold != null ? Number(row.low_stock_threshold) : null,
    expiryDate: row.expiry_date ?? null,
    notes: row.notes,
    linkedPurchaseId: row.linked_purchase_id,
    addedBy: toUser(row.added_by_profile),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toInventoryLogEntry(row: any): InventoryLogEntry {
  return {
    id: row.id,
    itemId: row.item_id,
    itemName: row.item_name,
    action: row.action,
    quantityChange: row.quantity_change != null ? Number(row.quantity_change) : null,
    oldLocation: row.old_location,
    newLocation: row.new_location,
    actor: toUser(row.actor),
    notes: row.notes,
    createdAt: row.created_at,
  };
}

export async function fetchInventoryItems(): Promise<InventoryItem[]> {
  const data = unwrap(
    await supabase
      .from('inventory_items')
      .select(INVENTORY_ITEM_SELECT)
      .order('updated_at', { ascending: false })
  );
  return (data as any[]).map(toInventoryItem);
}

export async function fetchInventoryLog(limit = 100): Promise<InventoryLogEntry[]> {
  const data = unwrap(
    await supabase
      .from('inventory_log')
      .select(INVENTORY_LOG_SELECT)
      .order('created_at', { ascending: false })
      .limit(limit)
  );
  return (data as any[]).map(toInventoryLogEntry);
}

async function logInventoryAction(
  itemId: string,
  itemName: string,
  action: InventoryLogEntry['action'],
  actorId: string,
  opts: { quantityChange?: number; oldLocation?: string; newLocation?: string; notes?: string } = {}
): Promise<void> {
  const { error } = await supabase.from('inventory_log').insert({
    item_id: itemId,
    item_name: itemName,
    action,
    quantity_change: opts.quantityChange ?? null,
    old_location: opts.oldLocation ?? null,
    new_location: opts.newLocation ?? null,
    actor_id: actorId,
    notes: opts.notes ?? null,
  });
  if (error) console.error('Failed to log inventory action:', error.message);
}

export async function addInventoryItem(
  input: NewInventoryItemInput,
  actor: User
): Promise<InventoryItem> {
  const inserted = unwrap(
    await supabase
      .from('inventory_items')
      .insert({
        name: input.name,
        category: input.category,
        quantity: input.quantity,
        unit: input.unit,
        location: input.location,
        low_stock_threshold: input.lowStockThreshold ?? null,
        expiry_date: input.expiryDate || null,
        notes: input.notes || null,
        added_by: actor.id,
      })
      .select(INVENTORY_ITEM_SELECT)
      .single()
  );
  const item = toInventoryItem(inserted);
  await logInventoryAction(item.id, item.name, 'added', actor.id, {
    quantityChange: input.quantity,
    newLocation: input.location,
    notes: input.notes,
  });
  return item;
}

export async function consumeInventoryItem(
  item: InventoryItem,
  quantity: number,
  actor: User,
  notes?: string
): Promise<void> {
  const newQty = Math.max(0, item.quantity - quantity);
  unwrap(
    await supabase
      .from('inventory_items')
      .update({ quantity: newQty })
      .eq('id', item.id)
      .select('id')
  );
  await logInventoryAction(item.id, item.name, 'consumed', actor.id, {
    quantityChange: -quantity,
    notes,
  });
}

export async function restockInventoryItem(
  item: InventoryItem,
  quantity: number,
  actor: User,
  notes?: string
): Promise<void> {
  const newQty = item.quantity + quantity;
  unwrap(
    await supabase
      .from('inventory_items')
      .update({ quantity: newQty })
      .eq('id', item.id)
      .select('id')
  );
  await logInventoryAction(item.id, item.name, 'restocked', actor.id, {
    quantityChange: quantity,
    notes,
  });
}

export async function moveInventoryItem(
  item: InventoryItem,
  newLocation: string,
  actor: User,
  notes?: string
): Promise<void> {
  unwrap(
    await supabase
      .from('inventory_items')
      .update({ location: newLocation })
      .eq('id', item.id)
      .select('id')
  );
  await logInventoryAction(item.id, item.name, 'moved', actor.id, {
    oldLocation: item.location,
    newLocation,
    notes,
  });
}

export async function updateInventoryItem(
  item: InventoryItem,
  updates: Partial<Pick<NewInventoryItemInput, 'name' | 'category' | 'quantity' | 'unit' | 'location' | 'lowStockThreshold' | 'expiryDate' | 'notes'>>,
  actor: User
): Promise<void> {
  const row: Record<string, unknown> = {};
  if (updates.name !== undefined) row.name = updates.name;
  if (updates.category !== undefined) row.category = updates.category;
  if (updates.quantity !== undefined) row.quantity = updates.quantity;
  if (updates.unit !== undefined) row.unit = updates.unit;
  if (updates.location !== undefined) row.location = updates.location;
  if (updates.lowStockThreshold !== undefined) row.low_stock_threshold = updates.lowStockThreshold;
  if (updates.expiryDate !== undefined) row.expiry_date = updates.expiryDate || null;
  if (updates.notes !== undefined) row.notes = updates.notes || null;

  unwrap(
    await supabase
      .from('inventory_items')
      .update(row)
      .eq('id', item.id)
      .select('id')
  );
  await logInventoryAction(item.id, updates.name ?? item.name, 'adjusted', actor.id, {
    quantityChange: updates.quantity !== undefined ? updates.quantity - item.quantity : undefined,
    oldLocation: updates.location !== undefined ? item.location : undefined,
    newLocation: updates.location,
  });
}

export async function deleteInventoryItem(id: string, itemName: string, actor: User): Promise<void> {
  await logInventoryAction(id, itemName, 'removed', actor.id);
  const { error } = await supabase.from('inventory_items').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ vendors

const VENDOR_SELECT = `
  id, name, type, comment, contact, photo_url, created_at, updated_at,
  created_by_profile:profiles!vendors_created_by_fkey(${PROFILE_FIELDS})
`;

function toVendor(row: any): Vendor {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    comment: row.comment ?? '',
    contact: row.contact ?? '',
    photoUrl: row.photo_url,
    createdBy: toUser(row.created_by_profile),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function fetchVendors(): Promise<Vendor[]> {
  const data = unwrap(
    await supabase
      .from('vendors')
      .select(VENDOR_SELECT)
      .order('name', { ascending: true })
  );
  return (data as any[]).map(toVendor);
}

export async function addVendor(input: NewVendorInput, actor: User): Promise<Vendor> {
  const inserted = unwrap(
    await supabase
      .from('vendors')
      .insert({
        name: input.name,
        type: input.type,
        comment: input.comment || '',
        contact: input.contact || '',
        photo_url: input.photoUrl || null,
        created_by: actor.id,
      })
      .select(VENDOR_SELECT)
      .single()
  );
  return toVendor(inserted);
}

export async function updateVendor(
  vendorId: string,
  updates: Partial<NewVendorInput>
): Promise<void> {
  const row: Record<string, unknown> = {};
  if (updates.name !== undefined) row.name = updates.name;
  if (updates.type !== undefined) row.type = updates.type;
  if (updates.comment !== undefined) row.comment = updates.comment;
  if (updates.contact !== undefined) row.contact = updates.contact;
  if (updates.photoUrl !== undefined) row.photo_url = updates.photoUrl || null;
  unwrap(
    await supabase.from('vendors').update(row).eq('id', vendorId).select('id')
  );
}

export async function deleteVendor(vendorId: string): Promise<void> {
  const { error } = await supabase.from('vendors').delete().eq('id', vendorId);
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ lost & found

const LOST_FOUND_SELECT = `
  id, title, description, location_last_seen, status, created_at, updated_at,
  reporter:profiles!lost_found_items_reported_by_fkey(${PROFILE_FIELDS}),
  resolver:profiles!lost_found_items_resolved_by_fkey(${PROFILE_FIELDS}),
  lost_found_responses(
    id, item_id, body, created_at,
    author:profiles!lost_found_responses_author_id_fkey(${PROFILE_FIELDS})
  )
`;

function toLostFoundResponse(row: any): LostFoundResponse {
  return {
    id: row.id,
    itemId: row.item_id,
    author: toUser(row.author),
    body: row.body,
    createdAt: row.created_at,
  };
}

function toLostFoundItem(row: any): LostFoundItem {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? '',
    locationLastSeen: row.location_last_seen ?? '',
    status: row.status,
    reportedBy: toUser(row.reporter),
    resolvedBy: toUser(row.resolver),
    responses: dedupById((row.lost_found_responses ?? []).map(toLostFoundResponse)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function fetchLostFoundItems(): Promise<LostFoundItem[]> {
  const data = unwrap(
    await supabase
      .from('lost_found_items')
      .select(LOST_FOUND_SELECT)
      .order('created_at', { ascending: false })
      .order('created_at', { referencedTable: 'lost_found_responses', ascending: true })
  );
  return (data as any[]).map(toLostFoundItem);
}

export async function reportLostItem(input: NewLostFoundInput, actor: User): Promise<LostFoundItem> {
  const inserted = unwrap(
    await supabase
      .from('lost_found_items')
      .insert({
        title: input.title,
        description: input.description || '',
        location_last_seen: input.locationLastSeen || '',
        reported_by: actor.id,
      })
      .select(LOST_FOUND_SELECT)
      .single()
  );
  return toLostFoundItem(inserted);
}

export async function addLostFoundResponse(
  itemId: string,
  body: string,
  actor: User
): Promise<void> {
  unwrap(
    await supabase
      .from('lost_found_responses')
      .insert({ item_id: itemId, author_id: actor.id, body })
      .select('id')
  );
}

export async function updateLostFoundStatus(
  itemId: string,
  status: LostFoundStatus,
  actor: User
): Promise<void> {
  const row: Record<string, unknown> = { status };
  if (status === 'resolved' || status === 'found') row.resolved_by = actor.id;
  unwrap(
    await supabase.from('lost_found_items').update(row).eq('id', itemId).select('id')
  );
}

export async function deleteLostFoundItem(itemId: string): Promise<void> {
  const { error } = await supabase.from('lost_found_items').delete().eq('id', itemId);
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ lists

const LIST_SELECT = `
  id, title, description, columns, created_at, updated_at,
  creator:profiles!lists_created_by_fkey(${PROFILE_FIELDS}),
  list_items(
    id, list_id, name, checked, data, sort_order, created_at
  )
`;

function toListItem(row: any): ListItem {
  return {
    id: row.id,
    listId: row.list_id,
    name: row.name,
    checked: row.checked,
    data: row.data ?? {},
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

function toLabList(row: any): LabList {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? '',
    columns: (row.columns ?? []) as ListColumn[],
    items: dedupById((row.list_items ?? []).map(toListItem)),
    createdBy: toUser(row.creator),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function fetchLists(): Promise<LabList[]> {
  const data = unwrap(
    await supabase
      .from('lists')
      .select(LIST_SELECT)
      .order('created_at', { ascending: false })
      .order('sort_order', { referencedTable: 'list_items', ascending: true })
  );
  return (data as any[]).map(toLabList);
}

export async function createList(input: NewListInput, actor: User): Promise<LabList> {
  const inserted = unwrap(
    await supabase
      .from('lists')
      .insert({
        title: input.title,
        description: input.description || '',
        created_by: actor.id,
      })
      .select(LIST_SELECT)
      .single()
  );
  return toLabList(inserted);
}

export async function updateList(
  listId: string,
  updates: { title?: string; description?: string; columns?: ListColumn[] }
): Promise<void> {
  const row: Record<string, unknown> = {};
  if (updates.title !== undefined) row.title = updates.title;
  if (updates.description !== undefined) row.description = updates.description;
  if (updates.columns !== undefined) row.columns = updates.columns;
  unwrap(
    await supabase.from('lists').update(row).eq('id', listId).select('id')
  );
}

export async function deleteList(listId: string): Promise<void> {
  const { error } = await supabase.from('lists').delete().eq('id', listId);
  if (error) throw new Error(error.message);
}

export async function addListItem(
  listId: string,
  input: NewListItemInput,
  sortOrder: number
): Promise<void> {
  unwrap(
    await supabase
      .from('list_items')
      .insert({
        list_id: listId,
        name: input.name,
        data: input.data ?? {},
        sort_order: sortOrder,
      })
      .select('id')
  );
}

export async function updateListItem(
  itemId: string,
  updates: { name?: string; checked?: boolean; data?: Record<string, unknown>; sort_order?: number }
): Promise<void> {
  const row: Record<string, unknown> = {};
  if (updates.name !== undefined) row.name = updates.name;
  if (updates.checked !== undefined) row.checked = updates.checked;
  if (updates.data !== undefined) row.data = updates.data;
  if (updates.sort_order !== undefined) row.sort_order = updates.sort_order;
  unwrap(
    await supabase.from('list_items').update(row).eq('id', itemId).select('id')
  );
}

export async function deleteListItem(itemId: string): Promise<void> {
  const { error } = await supabase.from('list_items').delete().eq('id', itemId);
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ equipment

// ------------------------------------------------- guest usage & consumable loans

/**
 * Cleared the first time `started_at` / `duration_minutes` are rejected, i.e.
 * migration 0027 has not been run yet.
 *
 * Separate from `usageLogAvailable` below on purpose. That one drops the usage
 * log entirely; this drops only the two columns 0027 adds. Without the split, a
 * database sitting between 0023 and 0027 loses every usage row rather than just
 * the run window — which is exactly what happened here: the columns were named
 * in the select before the migration was applied, and the PI's dashboard showed
 * zero sessions with four perfectly good rows in the table.
 */
let usageWindowAvailable = true;

const USAGE_CORE_SELECT = `
  id, equipment_id, visitor_name, affiliation, purpose, speed, duration, created_at,
  logger:profiles!equipment_usage_log_user_id_fkey(${PROFILE_FIELDS})
`;

const USAGE_WINDOW_FIELDS = 'started_at, duration_minutes,';

function usageSelect(): string {
  return usageWindowAvailable ? USAGE_WINDOW_FIELDS + USAGE_CORE_SELECT : USAGE_CORE_SELECT;
}

const LOAN_SELECT = `
  id, item_id, item_name, quantity, visitor_name, affiliation, notes, created_at,
  logger:profiles!consumable_loans_user_id_fkey(${PROFILE_FIELDS})
`;

/** Cleared the first time an insert rejects the 0024 columns. */
let usageDetailsAvailable = true;


function toEquipmentUsage(row: any): EquipmentUsage {
  return {
    id: row.id,
    equipmentId: row.equipment_id,
    visitorName: row.visitor_name,
    affiliation: row.affiliation ?? '',
    purpose: row.purpose ?? '',
    speed: row.speed ?? '',
    duration: row.duration ?? '',
    startedAt: row.started_at ?? null,
    durationMinutes: row.duration_minutes ?? null,
    loggedBy: toUser(row.logger),
    createdAt: row.created_at,
  };
}

function toConsumableLoan(row: any): ConsumableLoan {
  return {
    id: row.id,
    itemId: row.item_id ?? null,
    itemName: row.item_name,
    quantity: row.quantity ?? '',
    visitorName: row.visitor_name,
    affiliation: row.affiliation ?? '',
    notes: row.notes ?? '',
    loggedBy: toUser(row.logger),
    createdAt: row.created_at,
  };
}

/** One tap from a visitor. `userId` is set only when a lab member logs on their behalf. */
export async function logEquipmentUsage(
  input: NewUsageInput,
  userId?: string | null
): Promise<void> {
  const base = {
    equipment_id: input.equipmentId,
    visitor_name: input.visitorName.trim(),
    affiliation: input.affiliation?.trim() || '',
    purpose: input.purpose?.trim() || '',
    user_id: userId ?? null,
  };
  const withDetails = {
    ...base,
    speed: input.speed?.trim() || '',
    duration: input.duration?.trim() || '',
    started_at: input.startedAt ?? null,
    duration_minutes: input.durationMinutes ?? null,
  };

  // speed/duration arrive in migration 0024, started_at/duration_minutes in
  // 0027. Until each has been run those columns do not exist and the insert
  // would fail outright -- and unlike a failed read, that means a visitor taps
  // "I used this" and gets an error. Fall back to the columns that certainly
  // exist rather than lose the entry: a row saying somebody used the machine is
  // worth more than no row at all.
  //
  // The latch has to be read *here*, when choosing what to send. Retrying on it
  // alone meant the fallback worked exactly once: every later insert still led
  // with the missing columns, and with the latch already spent there was no
  // second attempt, so the raw "column speed does not exist" landed in a
  // visitor's error toast -- the precise outcome this is meant to avoid.
  let result = await supabase
    .from('equipment_usage_log')
    .insert(usageDetailsAvailable ? withDetails : base)
    .select('id');

  if (usageDetailsAvailable && isMissingSchemaError(result.error)) {
    usageDetailsAvailable = false;
    result = await supabase.from('equipment_usage_log').insert(base).select('id');
  }
  unwrap(result);
}

export async function fetchEquipmentUsage(limit = 200): Promise<EquipmentUsage[]> {
  const query = () =>
    supabase
      .from('equipment_usage_log')
      .select(usageSelect())
      .order('created_at', { ascending: false })
      .limit(limit);

  // This read had no fallback at all, and its only caller swallows errors — so
  // naming a column that did not exist yet turned the whole visitor log into a
  // convincing empty state rather than a failure anybody could see.
  let result = await query();
  if (usageWindowAvailable && isMissingSchemaError(result.error)) {
    usageWindowAvailable = false;
    result = await query();
  }

  return (unwrap(result) as any[]).map(toEquipmentUsage);
}

/**
 * Records what a visitor took. Deliberately does NOT touch inventory_items.quantity:
 * a mistyped number from a guest must not be able to corrupt real stock levels.
 */
export async function logConsumableLoan(
  input: NewLoanInput,
  userId?: string | null
): Promise<void> {
  unwrap(
    await supabase
      .from('consumable_loans')
      .insert({
        item_id: input.itemId ?? null,
        item_name: input.itemName.trim(),
        quantity: input.quantity?.trim() || '',
        visitor_name: input.visitorName.trim(),
        affiliation: input.affiliation?.trim() || '',
        notes: input.notes?.trim() || '',
        user_id: userId ?? null,
      })
      .select('id')
  );
}

export async function fetchConsumableLoans(limit = 200): Promise<ConsumableLoan[]> {
  const rows = unwrap(
    await supabase
      .from('consumable_loans')
      .select(LOAN_SELECT)
      .order('created_at', { ascending: false })
      .limit(limit)
  );
  return (rows as any[]).map(toConsumableLoan);
}

/**
 * Removing a log entry — a test row, a mistyped name.
 *
 * Both of these read the deleted id back and raise if nothing came out. Until
 * migration 0026 these tables carried no delete policy, and RLS answers a
 * blocked delete with success and zero rows rather than an error: the toast
 * would say "removed", the row would stay, and it would reappear on the next
 * refresh. Checking the result turns that silence into something you can see.
 */
async function deleteLogRow(table: 'equipment_usage_log' | 'consumable_loans', id: string) {
  const rows = unwrap(await supabase.from(table).delete().eq('id', id).select('id'));
  if (!rows || (rows as any[]).length === 0) {
    throw new Error('Could not remove that entry. Migration 0026 may not have been run.');
  }
}

export const deleteEquipmentUsage = (id: string) => deleteLogRow('equipment_usage_log', id);
export const deleteConsumableLoan = (id: string) => deleteLogRow('consumable_loans', id);

const EQUIPMENT_SELECT = `
  id, name, model, manufacturer, category, location, status, photo_url,
  purchase_date, warranty_expiry, service_vendor, service_contact_person,
  service_phone, notes, created_at, updated_at,
  added_by:profiles!equipment_added_by_fkey(${PROFILE_FIELDS}),
  issues:equipment_issues(
    id, equipment_id, title, description, status, fix_summary, fixed_by,
    fix_cost, created_at, resolved_at,
    reporter:profiles!equipment_issues_reported_by_fkey(${PROFILE_FIELDS}),
    responses:issue_responses(
      id, issue_id, body, created_at,
      author:profiles!issue_responses_author_id_fkey(${PROFILE_FIELDS})
    )
  ),
  maintenance:maintenance_logs(
    id, equipment_id, performed_by, description, cost, service_date,
    next_due_date, created_at,
    logger:profiles!maintenance_logs_logged_by_fkey(${PROFILE_FIELDS})
  )
`;

/**
 * Migration 0023 adds the usage log. Until it has been run the nested relation
 * does not exist and selecting it would 400 the whole equipment view — so the
 * first failure latches the flag and later queries drop it, matching how the
 * invoice and delivery columns are handled above.
 */
let usageLogAvailable = true;

/**
 * Cleared the first time `serial_number` is rejected, i.e. migration 0028 has
 * not been run.
 *
 * Same reasoning as every latch above, and it earns its keep here more than
 * most: a column added the night before a launch is exactly the one that might
 * not have been applied yet, and the instrument list going blank over a missing
 * serial would be a far worse outcome than the serial simply not showing.
 */
let serialAvailable = true;

// 0028 and 0029 share one flag: both are recent equipment columns, and a
// database missing either is a database missing both in practice.
const EQUIPMENT_EXTRA_FIELDS = 'serial_number, hide_from_guests,';

function equipmentSelect(): string {
  const base = serialAvailable ? EQUIPMENT_EXTRA_FIELDS + EQUIPMENT_SELECT : EQUIPMENT_SELECT;
  if (!usageLogAvailable) return base;
  // Shares usageSelect(), so the nested copy and the standalone read can never
  // drift into asking for different columns.
  return `${base},\n  usage:equipment_usage_log(${usageSelect()})`;
}

function toIssueResponse(row: any): IssueResponse {
  return {
    id: row.id,
    issueId: row.issue_id,
    author: toUser(row.author),
    body: row.body,
    createdAt: row.created_at,
  };
}

function toIssue(row: any): EquipmentIssue {
  return {
    id: row.id,
    equipmentId: row.equipment_id,
    reportedBy: toUser(row.reporter),
    title: row.title,
    description: row.description,
    status: row.status,
    fixSummary: row.fix_summary,
    fixedBy: row.fixed_by,
    fixCost: row.fix_cost != null ? Number(row.fix_cost) : null,
    responses: (row.responses ?? []).map(toIssueResponse),
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

function toMaintenanceLog(row: any): MaintenanceLog {
  return {
    id: row.id,
    equipmentId: row.equipment_id,
    performedBy: row.performed_by,
    description: row.description,
    cost: row.cost != null ? Number(row.cost) : null,
    serviceDate: row.service_date,
    nextDueDate: row.next_due_date,
    loggedBy: toUser(row.logger),
    createdAt: row.created_at,
  };
}

function toEquipment(row: any): Equipment {
  return {
    id: row.id,
    name: row.name,
    model: row.model,
    manufacturer: row.manufacturer,
    serialNumber: row.serial_number ?? '',
    hideFromGuests: row.hide_from_guests ?? false,
    category: row.category,
    location: row.location,
    status: row.status,
    photoUrl: row.photo_url,
    purchaseDate: row.purchase_date,
    warrantyExpiry: row.warranty_expiry,
    serviceVendor: row.service_vendor,
    serviceContactPerson: row.service_contact_person,
    servicePhone: row.service_phone,
    notes: row.notes,
    addedBy: toUser(row.added_by),
    issues: (row.issues ?? []).map(toIssue),
    maintenanceLogs: (row.maintenance ?? []).map(toMaintenanceLog),
    usageLog: (row.usage ?? []).map(toEquipmentUsage),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function fetchEquipment(): Promise<Equipment[]> {
  const query = () =>
    supabase.from('equipment').select(equipmentSelect()).order('name');

  // Narrowest fallback first, widening only as each one still fails: the serial
  // (0028), then the run window (0027), and only last the usage log entirely.
  // The other order would throw away every usage row over one missing column.
  let result = await query();
  if (serialAvailable && isMissingSchemaError(result.error)) {
    serialAvailable = false;
    result = await query();
  }
  if (usageWindowAvailable && isMissingSchemaError(result.error)) {
    usageWindowAvailable = false;
    result = await query();
  }
  if (usageLogAvailable && isMissingSchemaError(result.error)) {
    usageLogAvailable = false;
    result = await query();
  }

  return (unwrap(result) as any[]).map(toEquipment);
}

export async function addEquipment(
  input: NewEquipmentInput,
  userId: string
): Promise<Equipment> {
  const row = unwrap(
    await supabase
      .from('equipment')
      .insert({
        name: input.name,
        model: input.model ?? '',
        manufacturer: input.manufacturer ?? '',
        ...(serialAvailable
          ? { serial_number: input.serialNumber ?? '', hide_from_guests: input.hideFromGuests ?? false }
          : {}),
        category: input.category ?? 'other',
        location: input.location ?? '',
        service_vendor: input.serviceVendor ?? '',
        service_contact_person: input.serviceContactPerson ?? '',
        service_phone: input.servicePhone ?? '',
        notes: input.notes ?? '',
        purchase_date: input.purchaseDate || null,
        warranty_expiry: input.warrantyExpiry || null,
        added_by: userId,
      })
      .select(EQUIPMENT_SELECT)
      .single()
  );
  return toEquipment(row);
}

export async function updateEquipment(
  equipmentId: string,
  updates: Partial<NewEquipmentInput> & { status?: EquipmentStatus }
): Promise<void> {
  const row: Record<string, unknown> = {};
  if (updates.name !== undefined) row.name = updates.name;
  if (updates.model !== undefined) row.model = updates.model;
  if (updates.manufacturer !== undefined) row.manufacturer = updates.manufacturer;
  if (updates.serialNumber !== undefined && serialAvailable) row.serial_number = updates.serialNumber;
  if (updates.hideFromGuests !== undefined && serialAvailable) row.hide_from_guests = updates.hideFromGuests;
  if (updates.category !== undefined) row.category = updates.category;
  if (updates.location !== undefined) row.location = updates.location;
  if (updates.serviceVendor !== undefined) row.service_vendor = updates.serviceVendor;
  if (updates.serviceContactPerson !== undefined) row.service_contact_person = updates.serviceContactPerson;
  if (updates.servicePhone !== undefined) row.service_phone = updates.servicePhone;
  if (updates.notes !== undefined) row.notes = updates.notes;
  if (updates.purchaseDate !== undefined) row.purchase_date = updates.purchaseDate || null;
  if (updates.warrantyExpiry !== undefined) row.warranty_expiry = updates.warrantyExpiry || null;
  if (updates.status !== undefined) row.status = updates.status;
  unwrap(
    await supabase.from('equipment').update(row).eq('id', equipmentId).select('id')
  );
}

export async function deleteEquipment(equipmentId: string): Promise<void> {
  const { error } = await supabase.from('equipment').delete().eq('id', equipmentId);
  if (error) throw new Error(error.message);
}

export async function reportIssue(
  equipmentId: string,
  input: NewIssueInput,
  userId: string
): Promise<void> {
  unwrap(
    await supabase.from('equipment_issues').insert({
      equipment_id: equipmentId,
      reported_by: userId,
      title: input.title,
      description: input.description ?? '',
    }).select('id')
  );
}

export async function updateIssueStatus(
  issueId: string,
  status: IssueStatus,
  fixSummary?: string,
  fixedBy?: string,
  fixCost?: number
): Promise<void> {
  const row: Record<string, unknown> = { status };
  if (fixSummary !== undefined) row.fix_summary = fixSummary;
  if (fixedBy !== undefined) row.fixed_by = fixedBy;
  if (fixCost !== undefined) row.fix_cost = fixCost;
  if (status === 'fixed') row.resolved_at = new Date().toISOString();
  unwrap(
    await supabase.from('equipment_issues').update(row).eq('id', issueId).select('id')
  );
}

export async function addIssueResponse(
  issueId: string,
  body: string,
  userId: string
): Promise<void> {
  unwrap(
    await supabase.from('issue_responses').insert({
      issue_id: issueId,
      author_id: userId,
      body,
    }).select('id')
  );
}

export async function addMaintenanceLog(
  equipmentId: string,
  input: NewMaintenanceInput,
  userId: string
): Promise<void> {
  unwrap(
    await supabase.from('maintenance_logs').insert({
      equipment_id: equipmentId,
      performed_by: input.performedBy ?? '',
      description: input.description,
      cost: input.cost ?? null,
      service_date: input.serviceDate ?? todayISO(),
      next_due_date: input.nextDueDate || null,
      logged_by: userId,
    }).select('id')
  );
}

// ------------------------------------------------------------------ bookings

const BOOKABLE_ITEM_SELECT = `
  id, name, description, color, created_at, updated_at,
  creator:profiles!bookable_items_created_by_fkey(${PROFILE_FIELDS})
`;

const BOOKING_SELECT = `
  id, item_id, date, start_time, end_time, purpose, status, created_at,
  booker:profiles!bookings_booked_by_fkey(${PROFILE_FIELDS})
`;

function toBookableItem(row: any): BookableItem {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    color: row.color,
    createdBy: toUser(row.creator),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toBooking(row: any): Booking {
  return {
    id: row.id,
    itemId: row.item_id,
    bookedBy: toUser(row.booker),
    date: row.date,
    startTime: row.start_time,
    endTime: row.end_time,
    purpose: row.purpose ?? '',
    status: row.status,
    createdAt: row.created_at,
  };
}

export async function fetchBookableItems(): Promise<BookableItem[]> {
  const data = unwrap(
    await supabase
      .from('bookable_items')
      .select(BOOKABLE_ITEM_SELECT)
      .order('name')
  );
  return (data as any[]).map(toBookableItem);
}

export async function addBookableItem(
  input: NewBookableItemInput,
  userId: string
): Promise<BookableItem> {
  const row = unwrap(
    await supabase
      .from('bookable_items')
      .insert({
        name: input.name,
        description: input.description || '',
        color: input.color || '#8B5CF6',
        created_by: userId,
      })
      .select(BOOKABLE_ITEM_SELECT)
      .single()
  );
  return toBookableItem(row);
}

export async function deleteBookableItem(itemId: string): Promise<void> {
  const { error } = await supabase.from('bookable_items').delete().eq('id', itemId);
  if (error) throw new Error(error.message);
}

export async function fetchBookings(dateFrom?: string, dateTo?: string): Promise<Booking[]> {
  let query = supabase
    .from('bookings')
    .select(BOOKING_SELECT)
    .eq('status', 'confirmed')
    .order('date')
    .order('start_time');

  if (dateFrom) query = query.gte('date', dateFrom);
  if (dateTo) query = query.lte('date', dateTo);

  const data = unwrap(await query);
  return (data as any[]).map(toBooking);
}

export async function createBooking(
  input: NewBookingInput,
  userId: string
): Promise<Booking> {
  const row = unwrap(
    await supabase
      .from('bookings')
      .insert({
        item_id: input.itemId,
        booked_by: userId,
        date: input.date,
        start_time: input.startTime,
        end_time: input.endTime,
        purpose: input.purpose || '',
      })
      .select(BOOKING_SELECT)
      .single()
  );
  return toBooking(row);
}

/** Several parts in one insert (an overnight booking): the overlap check runs on each, and if one clashes none is saved. */
export async function createBookings(inputs: NewBookingInput[], userId: string): Promise<void> {
  unwrap(
    await supabase
      .from('bookings')
      .insert(inputs.map((input) => ({
        item_id: input.itemId,
        booked_by: userId,
        date: input.date,
        start_time: input.startTime,
        end_time: input.endTime,
        purpose: input.purpose || '',
      })))
      .select('id')
  );
}

export async function cancelBooking(bookingId: string): Promise<void> {
  unwrap(
    await supabase
      .from('bookings')
      .update({ status: 'cancelled' })
      .eq('id', bookingId)
      .select('id')
  );
}

// ------------------------------------------------------------------ quick links

const QUICK_LINK_SELECT = `id, title, url, created_at, added_by_profile:profiles!quick_links_added_by_fkey(${PROFILE_FIELDS})`;

function toQuickLink(row: any): QuickLink {
  return {
    id: row.id as string,
    title: row.title as string,
    url: row.url as string,
    addedBy: toUser(row.added_by_profile),
    createdAt: row.created_at as string,
  };
}

export async function fetchQuickLinks(): Promise<QuickLink[]> {
  const { data } = await supabase
    .from('quick_links')
    .select(QUICK_LINK_SELECT)
    .order('created_at', { ascending: true });
  return (data ?? []).map(toQuickLink);
}

export async function addQuickLink(title: string, url: string, userId: string): Promise<QuickLink> {
  const inserted = unwrap(
    await supabase
      .from('quick_links')
      .insert({ title, url, added_by: userId })
      .select(QUICK_LINK_SELECT)
      .single()
  );
  return toQuickLink(inserted);
}

export async function removeQuickLink(id: string): Promise<void> {
  unwrap(await supabase.from('quick_links').delete().eq('id', id).select('id'));
}

// ------------------------------------------------------------------ notebook

const NOTEBOOK_SELECT = `id, title, icon, body, drive_links, created_at, updated_at, added_by_profile:profiles!notebook_pages_added_by_fkey(${PROFILE_FIELDS})`;

function toNotebookPage(row: any): NotebookPage {
  const links = Array.isArray(row.drive_links) ? row.drive_links : [];
  return {
    id: row.id as string,
    title: row.title as string,
    icon: (row.icon as string) || '📄',
    body: (row.body as string) ?? '',
    driveLinks: links
      .filter((l: any) => l && typeof l.url === 'string')
      .map((l: any) => ({ url: l.url as string, title: (l.title as string) || l.url })),
    addedBy: toUser(row.added_by_profile),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/** Pages belonging to one user, most recently edited first. */
export async function fetchNotebookPages(userId: string): Promise<NotebookPage[]> {
  const rows = unwrap(
    await supabase
      .from('notebook_pages')
      .select(NOTEBOOK_SELECT)
      .eq('added_by', userId)
      .order('updated_at', { ascending: false })
  );
  return (rows ?? []).map(toNotebookPage);
}

export async function createNotebookPage(
  title: string,
  icon: string,
  userId: string
): Promise<NotebookPage> {
  const inserted = unwrap(
    await supabase
      .from('notebook_pages')
      .insert({ title, icon, added_by: userId })
      .select(NOTEBOOK_SELECT)
      .single()
  );
  return toNotebookPage(inserted);
}

export async function updateNotebookPage(
  id: string,
  updates: { title?: string; icon?: string; body?: string; driveLinks?: DriveLink[] }
): Promise<NotebookPage> {
  const row: Record<string, unknown> = {};
  if (updates.title !== undefined) row.title = updates.title;
  if (updates.icon !== undefined) row.icon = updates.icon;
  if (updates.body !== undefined) row.body = updates.body;
  if (updates.driveLinks !== undefined) row.drive_links = updates.driveLinks;

  const updated = unwrap(
    await supabase
      .from('notebook_pages')
      .update(row)
      .eq('id', id)
      .select(NOTEBOOK_SELECT)
      .single()
  );
  return toNotebookPage(updated);
}

export async function deleteNotebookPage(id: string): Promise<void> {
  unwrap(await supabase.from('notebook_pages').delete().eq('id', id).select('id'));
}

// ------------------------------------------------------------------ sample inventory

const SAMPLE_BOX_SELECT = `
  id, name, condition, location, created_at, updated_at,
  creator:profiles!sample_boxes_created_by_fkey(${PROFILE_FIELDS})
`;

const SAMPLE_SELECT = `
  id, name, box_id, container, volume, notes, copies, created_at, updated_at,
  owner:profiles!samples_added_by_fkey(${PROFILE_FIELDS})
`;

const SAMPLE_LOG_SELECT = `
  id, sample_id, action, details, created_at,
  actor:profiles!sample_log_actor_id_fkey(${PROFILE_FIELDS})
`;

function toSampleBox(row: any): SampleBox {
  return {
    id: row.id,
    name: row.name,
    condition: row.condition,
    location: row.location,
    createdBy: toUser(row.creator),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSample(row: any): Sample {
  return {
    id: row.id,
    name: row.name,
    boxId: row.box_id,
    container: row.container,
    volume: row.volume,
    notes: row.notes,
    copies: row.copies ?? 1,
    addedBy: toUser(row.owner),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSampleLogEntry(row: any): SampleLogEntry {
  return {
    id: row.id,
    sampleId: row.sample_id,
    action: row.action,
    details: row.details,
    actor: toUser(row.actor),
    createdAt: row.created_at,
  };
}

export async function fetchSampleBoxes(): Promise<SampleBox[]> {
  const data = unwrap(
    await supabase.from('sample_boxes').select(SAMPLE_BOX_SELECT).order('name')
  );
  return (data as any[]).map(toSampleBox);
}

/** PostgREST hands back at most 1000 rows a request; a lab's racks pass that. */
const PAGE = 1000;

export async function fetchSamples(): Promise<Sample[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const page = unwrap(
      await supabase
        .from('samples')
        .select(SAMPLE_SELECT)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, from + PAGE - 1)
    ) as any[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows.map(toSample);
}

export async function fetchOpenCheckouts(): Promise<SampleCheckout[]> {
  const data = unwrap(
    await supabase
      .from('sample_checkouts')
      .select(`id, sample_id, taken_at, taker:profiles!sample_checkouts_taken_by_fkey(${PROFILE_FIELDS})`)
      .is('returned_at', null)
      .order('taken_at')
  ) as any[];
  return data.map((row) => ({
    id: row.id,
    sampleId: row.sample_id,
    takenBy: toUser(row.taker),
    takenAt: row.taken_at,
  }));
}

export async function fetchSampleLog(): Promise<SampleLogEntry[]> {
  const data = unwrap(
    await supabase.from('sample_log').select(SAMPLE_LOG_SELECT).order('created_at', { ascending: false }).limit(200)
  );
  return (data as any[]).map(toSampleLogEntry);
}

export async function createSampleBox(
  input: { name: string; condition?: string; location?: string },
  actor: User
): Promise<SampleBox> {
  const inserted = unwrap(
    await supabase.from('sample_boxes').insert({
      name: input.name,
      condition: input.condition || '',
      location: input.location || '',
      created_by: actor.id,
    }).select(SAMPLE_BOX_SELECT).single()
  );
  return toSampleBox(inserted);
}

export async function updateSampleBox(
  boxId: string,
  updates: { name?: string; condition?: string; location?: string }
): Promise<void> {
  const row: Record<string, unknown> = {};
  if (updates.name !== undefined) row.name = updates.name;
  if (updates.condition !== undefined) row.condition = updates.condition;
  if (updates.location !== undefined) row.location = updates.location;
  unwrap(await supabase.from('sample_boxes').update(row).eq('id', boxId).select('id'));
}

export async function deleteSampleBox(boxId: string): Promise<void> {
  unwrap(await supabase.from('sample_boxes').delete().eq('id', boxId).select('id'));
}

export async function createSample(
  input: { name: string; boxId?: string | null; container?: string; volume?: string; notes?: string; copies?: number },
  actor: User
): Promise<Sample> {
  const inserted = unwrap(
    await supabase.from('samples').insert({
      name: input.name,
      box_id: input.boxId || null,
      container: input.container || '',
      volume: input.volume || '',
      notes: input.notes || '',
      copies: Math.max(1, Math.round(input.copies ?? 1)),
      added_by: actor.id,
    }).select(SAMPLE_SELECT).single()
  );
  const sample = toSample(inserted);
  await supabase.from('sample_log').insert({
    sample_id: sample.id,
    action: 'added',
    details: input.boxId ? `added to box` : 'added as loose sample',
    actor_id: actor.id,
  });
  return sample;
}

export async function bulkCreateSamples(
  rows: { name: string; container?: string; volume?: string; notes?: string; copies?: number }[],
  boxId: string | null,
  actor: User,
  source = 'CSV import'
): Promise<number> {
  if (rows.length === 0) return 0;
  const toInsert = rows.map((r) => ({
    name: r.name.trim(),
    box_id: boxId,
    container: r.container?.trim() || '',
    volume: r.volume?.trim() || '',
    notes: r.notes?.trim() || '',
    copies: Math.max(1, Math.round(r.copies ?? 1)),
    added_by: actor.id,
  }));
  const inserted = unwrap(
    await supabase.from('samples').insert(toInsert).select('id')
  ) as { id: string }[];
  const logRows = inserted.map((s) => ({
    sample_id: s.id,
    action: 'added',
    details: boxId ? `added to box (${source})` : `added as loose sample (${source})`,
    actor_id: actor.id,
  }));
  await supabase.from('sample_log').insert(logRows);
  return inserted.length;
}

export async function updateSample(
  sampleId: string,
  updates: { name?: string; container?: string; volume?: string; notes?: string; copies?: number },
  actor: User
): Promise<void> {
  const row: Record<string, unknown> = {};
  if (updates.name !== undefined) row.name = updates.name;
  if (updates.container !== undefined) row.container = updates.container;
  if (updates.volume !== undefined) row.volume = updates.volume;
  if (updates.notes !== undefined) row.notes = updates.notes;
  if (updates.copies !== undefined) row.copies = Math.max(1, Math.round(updates.copies));
  unwrap(await supabase.from('samples').update(row).eq('id', sampleId).select('id'));
  await supabase.from('sample_log').insert({
    sample_id: sampleId,
    action: 'updated',
    details: '',
    actor_id: actor.id,
  });
}

export async function moveSample(
  sampleId: string,
  toBoxId: string | null,
  fromBoxName: string,
  toBoxName: string,
  actor: User
): Promise<void> {
  unwrap(
    await supabase.from('samples').update({ box_id: toBoxId }).eq('id', sampleId).select('id')
  );
  const details = `moved from ${fromBoxName || 'loose'} to ${toBoxName || 'loose'}`;
  await supabase.from('sample_log').insert({
    sample_id: sampleId,
    action: 'moved',
    details,
    actor_id: actor.id,
  });
}

/** Top up an existing row ("two more KCl") in the database, not on the phone. */
export async function addSampleCopies(sampleId: string, delta: number, actor: User): Promise<number> {
  const copies = unwrap(
    await supabase.rpc('add_sample_copies', { p_sample_id: sampleId, p_delta: delta })
  ) as number | null;
  if (copies == null) throw new Error('That sample no longer exists.');
  await supabase.from('sample_log').insert({
    sample_id: sampleId,
    action: 'updated',
    details: `${delta > 0 ? '+' : ''}${delta} cop${Math.abs(delta) === 1 ? 'y' : 'ies'}, now ×${copies}`,
    actor_id: actor.id,
  });
  return copies;
}

/** Moves one sample; throws if it no longer exists rather than reporting success. */
export async function moveSampleTo(
  m: { sampleId: string; toBoxId: string | null; fromBoxName: string; toBoxName: string },
  actor: User
): Promise<void> {
  const moved = unwrap(
    await supabase.from('samples').update({ box_id: m.toBoxId }).eq('id', m.sampleId).select('id')
  ) as unknown[];
  if (moved.length === 0) throw new Error('That sample no longer exists.');
  await supabase.from('sample_log').insert({
    sample_id: m.sampleId,
    action: 'moved',
    details: `moved from ${m.fromBoxName || 'loose'} to ${m.toBoxName || 'loose'}`,
    actor_id: actor.id,
  });
}

/** The database refuses when every copy is already out, so two phones cannot both take the last one. */
export async function takeSample(sampleId: string, actor: User): Promise<void> {
  unwrap(await supabase.rpc('take_sample', { p_sample_id: sampleId, p_actor: actor.id }));
  await supabase.from('sample_log').insert({ sample_id: sampleId, action: 'taken', details: 'taken out', actor_id: actor.id });
}

/** Closes the returner's own open check-out if they have one, else the oldest. False if nothing was out. */
export async function returnSample(sampleId: string, actor: User): Promise<boolean> {
  const closed = unwrap(
    await supabase.rpc('return_sample', { p_sample_id: sampleId, p_actor: actor.id })
  ) as string | null;
  if (!closed) return false;
  await supabase.from('sample_log').insert({ sample_id: sampleId, action: 'returned', details: 'put back', actor_id: actor.id });
  return true;
}

export async function deleteSample(sampleId: string, actor: User): Promise<void> {
  const existing = unwrap(
    await supabase.from('samples').select('name').eq('id', sampleId).single()
  ) as any;
  await supabase.from('sample_log').insert({
    sample_id: sampleId,
    action: 'removed',
    details: existing?.name ?? '',
    actor_id: actor.id,
  });
  unwrap(await supabase.from('samples').delete().eq('id', sampleId).select('id'));
}

// ------------------------------------------------------------------ PI reminders

const REMINDER_SELECT = `
  id, member_id, title, note, due_date, recurrence, completed, completed_at,
  created_at, updated_at,
  member:profiles!pi_reminders_member_id_fkey(${PROFILE_FIELDS})
`;

function toPIReminder(row: any): PIReminder {
  return {
    id: row.id as string,
    memberId: row.member_id as string,
    member: toUser(row.member),
    title: row.title as string,
    note: (row.note as string) ?? '',
    dueDate: (row.due_date as string) ?? null,
    recurrence: (row.recurrence as ReminderRecurrence) ?? 'once',
    completed: Boolean(row.completed),
    completedAt: (row.completed_at as string) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/**
 * When a recurring reminder is next due.
 *
 * Counted from the date it was *due*, not the day it was ticked off, so a
 * yearly safety check done three weeks late still comes back on its own
 * anniversary rather than drifting later every year. If it has fallen so far
 * behind that the next slot is already past, keep stepping until it lands in
 * the future — otherwise ticking off a year-old monthly check would just mark
 * it overdue again the moment the screen refreshed.
 */
function nextDueDate(from: string | null, recurrence: ReminderRecurrence): string | null {
  if (recurrence === 'once') return from;
  const today = todayISO();
  let next = from ?? today;
  const step = (d: string) =>
    recurrence === 'weekly'
      ? addDaysISO(d, 7)
      : addMonthsISO(d, recurrence === 'monthly' ? 1 : recurrence === 'quarterly' ? 3 : 12);

  next = step(next);
  // Bounded: a decade of weekly slots is 522 steps, so this can never spin.
  for (let i = 0; i < 600 && next <= today; i += 1) next = step(next);
  return next;
}

export async function fetchPIReminders(): Promise<PIReminder[]> {
  const rows = unwrap(
    await supabase
      .from('pi_reminders')
      .select(REMINDER_SELECT)
      .order('due_date', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: false })
  );
  return ((rows as any[]) ?? []).map(toPIReminder);
}

export async function createPIReminder(input: NewPIReminderInput): Promise<PIReminder> {
  const inserted = unwrap(
    await supabase
      .from('pi_reminders')
      .insert({
        member_id: input.memberId,
        title: input.title,
        note: input.note ?? '',
        due_date: input.dueDate || null,
        recurrence: input.recurrence ?? 'once',
      })
      .select(REMINDER_SELECT)
      .single()
  );
  return toPIReminder(inserted);
}

export async function updatePIReminder(
  id: string,
  updates: {
    memberId?: string;
    title?: string;
    note?: string;
    dueDate?: string | null;
    recurrence?: ReminderRecurrence;
  }
): Promise<PIReminder> {
  const row: Record<string, unknown> = {};
  if (updates.memberId !== undefined) row.member_id = updates.memberId;
  if (updates.title !== undefined) row.title = updates.title;
  if (updates.note !== undefined) row.note = updates.note;
  if (updates.dueDate !== undefined) row.due_date = updates.dueDate || null;
  if (updates.recurrence !== undefined) row.recurrence = updates.recurrence;

  const updated = unwrap(
    await supabase.from('pi_reminders').update(row).eq('id', id).select(REMINDER_SELECT).single()
  );
  return toPIReminder(updated);
}

/**
 * Tick a reminder off.
 *
 * A one-off is finished and stays finished. A recurring one is never finished —
 * it just rolls forward to its next slot, which is the whole reason the two
 * kinds are one table rather than two screens.
 */
export async function completePIReminder(reminder: PIReminder): Promise<PIReminder> {
  const recurring = reminder.recurrence !== 'once';
  const updated = unwrap(
    await supabase
      .from('pi_reminders')
      .update({
        completed: !recurring,
        completed_at: new Date().toISOString(),
        due_date: recurring ? nextDueDate(reminder.dueDate, reminder.recurrence) : reminder.dueDate,
      })
      .eq('id', reminder.id)
      .select(REMINDER_SELECT)
      .single()
  );
  return toPIReminder(updated);
}

/** Undo a tick on a one-off — the recurring ones are never in this state. */
export async function reopenPIReminder(id: string): Promise<PIReminder> {
  const updated = unwrap(
    await supabase
      .from('pi_reminders')
      .update({ completed: false, completed_at: null })
      .eq('id', id)
      .select(REMINDER_SELECT)
      .single()
  );
  return toPIReminder(updated);
}

export async function deletePIReminder(id: string): Promise<void> {
  unwrap(await supabase.from('pi_reminders').delete().eq('id', id).select('id'));
}

// ---------------------------------------------------------------- vendor page

function toVendorSubmission(row: any): VendorSubmission {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    company: row.company,
    phone: row.phone,
    email: row.email,
    message: row.message,
    status: row.status,
    createdAt: row.created_at,
  };
}

export async function fetchVendorSubmissions(): Promise<VendorSubmission[]> {
  const rows = unwrap(
    await supabase
      .from('vendor_submissions')
      .select('id, kind, name, company, phone, email, message, status, created_at')
      .eq('status', 'new')
      .order('created_at', { ascending: false })
      .limit(200)
  );
  return (rows ?? []).map(toVendorSubmission);
}

export async function setVendorSubmissionStatus(id: string, status: VendorSubmissionStatus): Promise<void> {
  unwrap(await supabase.from('vendor_submissions').update({ status }).eq('id', id).select('id'));
}

export interface VendorPageSettings {
  quoteEmail: string | null;
  whatsappNumber: string | null;
}

export async function fetchVendorPageSettings(): Promise<VendorPageSettings> {
  const row = unwrap(
    await supabase.from('vendor_page_settings').select('quote_email, whatsapp_number').eq('id', 1).maybeSingle()
  ) as { quote_email: string | null; whatsapp_number: string | null } | null;
  return { quoteEmail: row?.quote_email ?? null, whatsappNumber: row?.whatsapp_number ?? null };
}

/** The one-line notice shown on the lab's wall screen (migration 0036). */
export async function fetchWallNotice(): Promise<{ text: string | null; until: string | null }> {
  const row = unwrap(
    await supabase.from('vendor_page_settings').select('wall_notice, wall_notice_until').eq('id', 1).maybeSingle()
  ) as { wall_notice: string | null; wall_notice_until: string | null } | null;
  return { text: row?.wall_notice ?? null, until: row?.wall_notice_until ?? null };
}

export async function setWallNotice(text: string | null, until: string | null): Promise<void> {
  const rows = unwrap(
    await supabase
      .from('vendor_page_settings')
      .update({ wall_notice: text, wall_notice_until: until, updated_at: new Date().toISOString() })
      .eq('id', 1)
      .select('id')
  );
  if (!rows?.length) throw new Error('Settings are missing. Run migrations 0033 and 0036.');
}

/** A song picked for one day on the wall screen (migration 0041). `day` is YYYY-MM-DD. */
export interface WallSong { day: string; title: string; artist: string; album: string | null; year: string | null; coverUrl: string | null }

export async function fetchWallSongs(fromDay: string): Promise<WallSong[]> {
  const rows = unwrap(
    await supabase.from('wall_songs').select('day, title, artist, album, year, cover_url').gte('day', fromDay).order('day').limit(120)
  ) as { day: string; title: string; artist: string; album: string | null; year: string | null; cover_url: string | null }[] | null;
  return (rows ?? []).map((r) => ({ day: r.day, title: r.title, artist: r.artist, album: r.album, year: r.year, coverUrl: r.cover_url }));
}

export async function setWallSong(song: WallSong): Promise<void> {
  unwrap(
    await supabase.from('wall_songs').upsert({
      day: song.day, title: song.title, artist: song.artist, album: song.album, year: song.year, cover_url: song.coverUrl,
    })
  );
}

export async function deleteWallSong(day: string): Promise<void> {
  unwrap(await supabase.from('wall_songs').delete().eq('day', day));
}

export async function setVendorPageSettings(settings: VendorPageSettings): Promise<void> {
  const rows = unwrap(
    await supabase
      .from('vendor_page_settings')
      .update({ quote_email: settings.quoteEmail, whatsapp_number: settings.whatsappNumber, updated_at: new Date().toISOString() })
      .eq('id', 1)
      .select('id')
  );
  if (!rows?.length) throw new Error('Vendor page settings are missing. Run migration 0033.');
}
