/**
 * @openapi
 * components:
 *   schemas:
 *     DataWriteResponse:
 *       type: object
 *       required:
 *         - _target
 *         - _id
 *         - _version
 *         - result
 *         - _seq_no
 *         - _primary_term
 *       properties:
 *         _target:
 *           type: string
 *           description: Target source alias or identifier.
 *           example: app-logs
 *         _id:
 *           type: string
 *           description: Document identifier within the target collection.
 *           example: doc_01J9Z4K8M2N3P4Q5R6S7T8
 *         _version:
 *           type: integer
 *           description: Monotonic CAS-derived version indicator.
 *         result:
 *           type: string
 *           enum: [created, updated, deleted, noop]
 *           description: Mutation outcome applied to the document.
 *           example: created
 *         _seq_no:
 *           type: integer
 *           description: Sequence number token derived from Couchbase CAS.
 *         _primary_term:
 *           type: integer
 *           description: Primary term token (1 for Couchbase vBucket active state).
 *     DataGetResponse:
 *       type: object
 *       required:
 *         - _target
 *         - _id
 *         - found
 *       properties:
 *         _target:
 *           type: string
 *           description: Target source alias or identifier.
 *           example: app-logs
 *         _id:
 *           type: string
 *           description: Document identifier.
 *           example: doc_01J9Z4K8M2N3P4Q5R6S7T8
 *         _version:
 *           type: integer
 *           description: Current document version when found.
 *         found:
 *           type: boolean
 *           description: True if the document exists and passes row-level security.
 *         _source:
 *           type: object
 *           additionalProperties: true
 *           description: Document payload after field-level security projection.
 *     DataCountResponse:
 *       type: object
 *       required:
 *         - count
 *       properties:
 *         count:
 *           type: integer
 *           description: Total number of matching documents visible to the caller.
 *     DataTaskStatus:
 *       type: object
 *       required:
 *         - completed
 *         - task
 *       properties:
 *         completed:
 *           type: boolean
 *           description: True when the background by-query task has finished.
 *         task:
 *           type: object
 *           description: Task execution progress and counters.
 *           properties:
 *             id:
 *               type: string
 *               description: Task identifier.
 *               example: 65f5e4a3b9e77c001a2b3c99
 *             action:
 *               type: string
 *               description: Operation type (update_by_query or delete_by_query).
 *               example: delete_by_query
 *             total:
 *               type: integer
 *               description: Total candidate documents matched.
 *             updated:
 *               type: integer
 *               description: Documents updated so far.
 *             deleted:
 *               type: integer
 *               description: Documents deleted so far.
 *             version_conflicts:
 *               type: integer
 *               description: Documents skipped due to optimistic concurrency conflicts.
 */

/**
 * @openapi
 * /api/v2/data/{target}/_doc:
 *   post:
 *     summary: Create a document with server-generated ID
 *     description: Inserts a new JSON document into the target source collection with an automatically generated identifier.
 *     operationId: createDataDocumentAutoId
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: target
 *         required: true
 *         schema:
 *           type: string
 *         description: Source alias or ID.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       '201':
 *         description: Document created.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/DataWriteResponse'
 *       '401':
 *         description: Missing or invalid API key.
 *       '403':
 *         description: Insufficient data privileges on target source.
 *
 * /api/v2/data/{target}/_doc/{id}:
 *   put:
 *     summary: Index or replace a document by ID
 *     description: Upserts or replaces a JSON document by ID, supporting optimistic concurrency via if_seq_no and if_primary_term or op_type=create.
 *     operationId: putDataDocument
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: target
 *         required: true
 *         schema:
 *           type: string
 *         description: Source alias or ID.
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Document ID.
 *       - in: query
 *         name: op_type
 *         schema:
 *           type: string
 *           enum: [index, create]
 *         description: Set to create for insert-only semantics (409 if document exists).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       '200':
 *         description: Document updated.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/DataWriteResponse'
 *       '201':
 *         description: Document created.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/DataWriteResponse'
 *       '409':
 *         description: Version conflict or document already exists.
 *   get:
 *     summary: Retrieve a document by ID
 *     description: Fetches a single document by ID, enforcing source read privileges, row-level security, and field-level projection.
 *     operationId: getDataDocument
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: target
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: Document found.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/DataGetResponse'
 *       '404':
 *         description: Document not found or hidden by row-level security.
 *   delete:
 *     summary: Delete a document by ID
 *     description: Deletes a single document by ID when the caller holds delete privileges on the target source.
 *     operationId: deleteDataDocument
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: target
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: Document deleted.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/DataWriteResponse'
 *       '404':
 *         description: Document not found.
 *
 * /api/v2/data/{target}/_update/{id}:
 *   post:
 *     summary: Partially update a document by ID
 *     description: Applies a partial doc merge, optional doc_as_upsert, or deterministic script mutation with CAS retry semantics.
 *     operationId: updateDataDocument
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: target
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       '200':
 *         description: Document updated or noop.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/DataWriteResponse'
 *
 * /api/v2/data/_bulk:
 *   post:
 *     summary: Execute streaming NDJSON bulk operations
 *     description: Processes newline-delimited JSON action/metadata pairs (index, create, update, delete) with bounded concurrency and per-item privilege enforcement.
 *     operationId: bulkDataOperations
 *     tags: [Data]
 *     requestBody:
 *       required: true
 *       content:
 *         application/x-ndjson:
 *           schema:
 *             type: string
 *     responses:
 *       '200':
 *         description: Bulk operation item results.
 *
 * /api/v2/data/{target}/_count:
 *   post:
 *     summary: Count documents matching a Query DSL filter
 *     description: Counts documents in the target source matching an optional Query DSL predicate, subject to row-level security.
 *     operationId: countDataDocuments
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: target
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       '200':
 *         description: Document count.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/DataCountResponse'
 *
 * /api/v2/data/{target}/_delete_by_query:
 *   post:
 *     summary: Delete documents matching a Query DSL filter
 *     description: Synchronously or asynchronously (wait_for_completion=false) deletes documents matching a Query DSL predicate.
 *     operationId: deleteDataByQuery
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: target
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: wait_for_completion
 *         schema:
 *           type: boolean
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       '200':
 *         description: Synchronous summary or asynchronous task handle.
 *
 * /api/v2/data/{target}/_update_by_query:
 *   post:
 *     summary: Update documents matching a Query DSL filter
 *     description: Synchronously or asynchronously applies a deterministic script or field mutation across documents matching a Query DSL predicate.
 *     operationId: updateDataByQuery
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: target
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: wait_for_completion
 *         schema:
 *           type: boolean
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       '200':
 *         description: Synchronous summary or asynchronous task handle.
 *
 * /api/v2/data/_tasks/{taskId}:
 *   get:
 *     summary: Get background by-query task status
 *     description: Returns status and counters for an asynchronous _update_by_query or _delete_by_query task owned by the caller's team.
 *     operationId: getDataTask
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: Task status.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/DataTaskStatus'
 *       '404':
 *         description: Task not found.
 *
 * /api/v2/data/_tasks/{taskId}/_cancel:
 *   post:
 *     summary: Cancel a running background by-query task
 *     description: Requests cooperative cancellation of a running _update_by_query or _delete_by_query task.
 *     operationId: cancelDataTask
 *     tags: [Data]
 *     parameters:
 *       - in: path
 *         name: taskId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: Cancellation acknowledged.
 *       '404':
 *         description: Task not found.
 */
export {};
