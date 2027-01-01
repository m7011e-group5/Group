//Discussion posts inside a study group ("group room").
//Mounted in server.js as: app.use("/group/:groupId/posts", require("./posts.js"));
const express = require("express");
const crypto = require("crypto");
const pool = require("./db.js");
const { auth } = require("./auth.js");

const router = express.Router({ mergeParams: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

//Every route -> signed in + valid group id + member of the group
router.use(auth);

router.use(async (req, res, next) => {
    try {
        if (!UUID.test(req.params.groupId)) {
            return res.status(400).json({ error: "Invalid group id" });
        }
        const member = await pool.query(
            `SELECT 1 FROM "GroupMember" WHERE group_id = $1 AND user_id = $2`,
            [req.params.groupId, req.user.id]
        );
        if (member.rowCount === 0) {
            return res.status(403).json({ error: "You are not a member of this group" });
        }
        next();
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});

// GET all posts in the group, newest first
router.get("/", async (req, res) => {
    try {
        const posts = await pool.query(
            `SELECT post_id, group_id, author_id, author_name, body, created_at
             FROM "GroupPost"
             WHERE group_id = $1
             ORDER BY created_at DESC
             LIMIT 200`,
            [req.params.groupId]
        );
        res.json(posts.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});

// POST a new post
router.post("/", async (req, res) => {
    try {
        const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
        if (body.length < 1 || body.length > 2000) {
            return res.status(400).json({ error: "A post must be 1-2000 characters" });
        }
        const created = await pool.query(
            `INSERT INTO "GroupPost" (post_id, group_id, author_id, author_name, body)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING post_id, group_id, author_id, author_name, body, created_at`,
            [crypto.randomUUID(), req.params.groupId, req.user.id, req.user.username || "student", body]
        );
        res.status(201).json(created.rows[0]);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});

// DELETE a post: its author, or the owner of the group
router.delete("/:postId", async (req, res) => {
    try {
        if (!UUID.test(req.params.postId)) {
            return res.status(400).json({ error: "Invalid post id" });
        }
        const post = await pool.query(
            `SELECT author_id FROM "GroupPost" WHERE post_id = $1 AND group_id = $2`,
            [req.params.postId, req.params.groupId]
        );
        if (post.rowCount === 0) {
            return res.status(404).json({ error: "Post not found" });
        }
        const group = await pool.query(
            `SELECT owner_id FROM "StudyGroup" WHERE group_id = $1`,
            [req.params.groupId]
        );
        const isAuthor = post.rows[0].author_id === req.user.id;
        const isOwner = group.rows[0]?.owner_id === req.user.id;
        if (!isAuthor && !isOwner) {
            return res.status(403).json({ error: "Only the author or the group owner can delete a post" });
        }
        await pool.query(`DELETE FROM "GroupPost" WHERE post_id = $1`, [req.params.postId]);
        res.json({ message: "Post deleted" });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});

module.exports = router;