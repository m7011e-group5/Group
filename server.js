const express = require("express");
const app = express();
const cors = require("cors");
const pool = require("./db.js");

// middleware
app.use(cors());
app.use(express.json());

const { auth } = require("./auth.js");
const { connectRabbitMQ, publishEvent } = require("./rabbitmq.js");
const crypto = require("crypto");
const { serviceAuth } = require("./authservice.js");
// GET students joined groups
app.get("/group/me", auth, async (req, res) => {
    try {
        const userId = req.user.id;

        const groups = await pool.query(
            `SELECT "StudyGroup".*
             FROM "StudyGroup"
             JOIN "GroupMember"
             ON "StudyGroup".group_id = "GroupMember".group_id
             WHERE "GroupMember".user_id = $1`,
            [userId]
        );

        res.json(groups.rows);

    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});


// POST create group
app.post("/group", auth, async (req, res) => {
    try {
        const userId = req.user.id;
        const groupId = crypto.randomUUID();
        const {
            course_id,
            max_members,
            study_style,
            study_location,
            study_goal
        } = req.body;
        // control preferences for the group
        if (
            !Number.isInteger(course_id) || course_id <= 0 ||
            !Number.isInteger(max_members) || max_members <= 0 ||
            !["practical", "discussion", "individual"].includes(study_style) ||
            !["campus", "online", "hybrid"].includes(study_location) ||
            !["pass", "high_grade", "understanding"].includes(study_goal)
        ) {

            
            return res.json({
                error: "Invalid preferences or course ID"
            });
        }


        const newGroup = await pool.query(
            `WITH new_group AS (
                INSERT INTO "StudyGroup"
                (group_id, course_id, owner_id, max_members,
                study_style, study_location, study_goal)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                RETURNING *
            ),
            new_member AS (
                INSERT INTO "GroupMember"
                (user_id, group_id)
                SELECT owner_id, group_id
                FROM new_group
            )
            SELECT * FROM new_group`,
            [
                groupId,
                course_id,
                userId,
                max_members,
                study_style,
                study_location,
                study_goal
            ]
        );
        await publishEvent({
            type: "group_created",
            group_id: groupId,
            course_id: course_id,
            owner_id: userId,
            max_members: max_members,
            study_style: study_style,
            study_location: study_location,
            study_goal: study_goal
        });  
        res.json(newGroup.rows[0]);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});


// GET specific group will be used for group detail
app.get("/group/:groupId", auth, async (req, res) => {
    try {
        const groupId = req.params.groupId;

        const group = await pool.query(
            `SELECT *
             FROM "StudyGroup"
             WHERE group_id = $1`,
            [groupId]
        );

        if (group.rowCount === 0) {
            return res.status(404).json({
                error: "Group not found"
            });
        }

        res.json(group.rows[0]);

    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});


// GET the members list the user is part of
app.get("/group/:groupId/members", auth, async (req, res) => {
    try {
        const userId = req.user.id;
        const groupId = req.params.groupId;

       
        const membership = await pool.query(
            `SELECT *
             FROM "GroupMember"
             WHERE group_id = $1
             AND user_id = $2`,
            [groupId, userId]
        );

        //check if status is given correct err msg
        if (membership.rowCount === 0) {
            return res.json({
                error: "You are not a member of this group"
            });
        }

        // Get all members of the group
        const members = await pool.query(
            `SELECT *
             FROM "GroupMember"
             WHERE group_id = $1`,
            [groupId]
        );

        res.json(members.rows);

    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});

// POST join a group
app.post("/group/:groupId/join", auth, async (req, res) => {
    try {
        const groupId = req.params.groupId;
        const userId = req.user.id;
        //Check if group exsist
        const group = await pool.query(
            `SELECT *
                FROM "StudyGroup"
                WHERE group_id = $1`,
            [groupId]
        );
        if (group.rowCount === 0) {
            return res.status(404).json({
                error: "Group not found"
            });
        }

        // Check if user is already a member
        const membership = await pool.query(
            `SELECT *
            FROM "GroupMember"
            WHERE group_id = $1
            AND user_id = $2`,
            [groupId, userId]
        );

        if (membership.rowCount > 0) {
            return res.status(409).json({
                error: "User is already a member of this group"
            });
        }

        // count current members
        const memberCount = await pool.query(
        `SELECT COUNT(*) AS total
        FROM "GroupMember"
        WHERE group_id = $1`,
        [groupId]
        );

        const currentMembers = Number(memberCount.rows[0].total);
        const maxMembers = group.rows[0].max_members;
        if (currentMembers >= maxMembers) {
            return res.status(409).json({
                error: "Group is full"
            });
        }

        const newMember = await pool.query(
            `INSERT INTO "GroupMember"
            (user_id, group_id)
            VALUES ($1, $2)
            RETURNING *`,
            [userId, groupId]
        );
        await publishEvent({
            type: "member_joined",
            group_id: groupId,
            user_id: userId
        });
        res.status(201).json(newMember.rows[0]);

    }
    catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});
// DELETE leave a group for members
app.delete("/group/:groupId/leave", auth, async (req, res) => {
    try {
        const groupId = req.params.groupId;
        const userId = req.user.id;

        const group = await pool.query(
            `SELECT *
             FROM "StudyGroup"
             WHERE group_id = $1`,
            [groupId]
        );

        if (group.rowCount === 0) {
            return res.status(404).json({
                error: "Group not found"
            });
        }

        if (group.rows[0].owner_id === userId) {
            return res.status(403).json({
                error: "Owner needs to delet group to leave"
            });
        }

        // Remove user from the group
        const membership = await pool.query(
            `DELETE FROM "GroupMember"
             WHERE group_id = $1
             AND user_id = $2
             RETURNING *`,
            [groupId, userId]
        );
        await publishEvent({
            type: "member_left",
            group_id: groupId,
            user_id: userId
        });
        res.json({
            message: "Member left the group"
        });

    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }
});
// DELETE a group
app.delete("/group/:groupId", auth, async (req, res) => {
    try {
        const groupId = req.params.groupId;
        const userId = req.user.id;

        // Check if group exists
        const group = await pool.query(
            `SELECT *
             FROM "StudyGroup"
             WHERE group_id = $1`,
            [groupId]
        );

        if (group.rowCount === 0) {
            return res.status(404).json({
                error: "Group not found"
            });
        }

        if (group.rows[0].owner_id !== userId) {
            return res.status(403).json({
                error: "Only the owner can delete the group"
            });
        }

        // Delete the group
        await pool.query(
            `DELETE FROM "StudyGroup"
             WHERE group_id = $1
             AND owner_id = $2`,
            [groupId, userId]
        );
        await publishEvent({
            type: "group_deleted",
            group_id: groupId
        });
        res.json({
            message: "Group successfully deleted"
        });

    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: "Database error" });
    }

// GET a specific group and its members for Recommendation
app.get("/internal/groups/:groupId",serviceAuth, async (req, res) => {
    try {
        const groupId = req.params.groupId;

        const group = await pool.query(`
            SELECT *
            FROM "StudyGroup"
            WHERE group_id = $1
        `, [groupId]);

        if (group.rowCount === 0) {
            return res.status(404).json({
                error: "Group not found"
            });
        }

        const members = await pool.query(`
            SELECT user_id
            FROM "GroupMember"
            WHERE group_id = $1
        `, [groupId]);

        res.json({
            ...group.rows[0],
            members: members.rows.map(member => member.user_id),
            member_count: members.rowCount
        });

    } catch (err) {
        console.error(err.message);
        res.status(500).json({error: "Database error"});
    }
});

// GET all groups and their members for a specific course
app.get("/internal/groups/course/:courseId",
    serviceAuth, async (req, res) => {

    try {
        const courseId = Number(req.params.courseId);

        if (!Number.isInteger(courseId) || courseId <= 0) {
            return res.status(400).json({
                error: "Invalid course ID"
            });
        }

        const groups = await pool.query(`
            SELECT *
            FROM "StudyGroup"
            WHERE course_id = $1
        `, [courseId]);

        const result = [];

        for (const group of groups.rows) {

            const members = await pool.query(`
                SELECT user_id
                FROM "GroupMember"
                WHERE group_id = $1
            `, [group.group_id]);

            result.push({
                ...group,
                members: members.rows.map(member => member.user_id),
                member_count: members.rowCount
            });
        }

        res.json(result);

    } catch (err) {
        console.error(err.message);
        res.status(500).json({error: "Database error"
        });
    }
});

});
app.use("/group/:groupId/posts", require("./posts.js"));
app.listen(5000, async () => {
    console.log("server has started on port 5000");

    try {
        await connectRabbitMQ();
    } catch (err) {
        console.error("profile-rabbitmq connection failed:", err.message);
    }
});