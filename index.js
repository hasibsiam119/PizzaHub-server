import express from 'express';
import cors from 'cors';
import 'dotenv/config'
import { MongoClient } from 'mongodb';
import { ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";
import Stripe from "stripe";

const app = express();
const PORT = process.env.PORT || 8000;
app.use(cors());
app.use(express.json());
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const client = new MongoClient(process.env.BETTER_AUTH_DB_URL);
export async function connectToMongoDB() {
    try {
        await client.connect();
        console.log("You successfully connected to MongoDB!");
        return client;
    } catch (err) {
        console.dir(err);
    }
}

const connectedClient = await connectToMongoDB()
const db = connectedClient.db("pizzahub");
const menu = db.collection("menu")
const menuItems = db.collection("menuItems");
const users = db.collection("user");



//jwt

const JWKS = createRemoteJWKSet(
    new URL(`${process.env.CLIENT_URL}/api/auth/jwks`)
);

const verifyToken = async (req, res, next) => {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
        return res.status(401).send({
            message: "Unauthorized!"
        });
    }

    const token = authHeader.split(" ")[1];

    try {
        const { payload } = await jwtVerify(token, JWKS);

        req.user = payload;

        next();
    } catch (error) {
        return res.status(401).send({
            message: "Invalid or expired token"
        });
    }
};

// ---------------- Admin Middleware ----------------

const verifyAdmin = async (req, res, next) => {

    const authHeader = req.headers.authorization;

    if (!authHeader) {
        return res.status(401).send({ msg: "Unauthorized!" });
    }

    const token = authHeader.split(" ")[1];

    if (!token) {
        return res.status(401).send({ msg: "Unauthorized!" });
    }

    const JWKS = createRemoteJWKSet(
        new URL(`${process.env.CLIENT_URL}/api/auth/jwks`),
    );

    try {
        const { payload } = await jwtVerify(token, JWKS);

        // শুধুমাত্র admin রোল থাকলে অনুমতি
        if (payload.role !== "admin") {
            return res.status(403).send({
                msg: "আপনি অ্যাডমিন নন! এই কাজটি করার অনুমতি আপনার নেই।",
            });
        }

        req.user = payload;
        next();

    } catch (error) {
        return res.status(500).send({ msg: "Server Error!" });
    }
};


// ---------------- Vendor Middleware ----------------

const verifyVendor = async (req, res, next) => {

    const authHeader = req.headers.authorization;

    if (!authHeader) {
        return res.status(401).send({ msg: "Unauthorized!" });
    }

    const token = authHeader.split(" ")[1];

    if (!token) {
        return res.status(401).send({ msg: "Unauthorized!" });
    }

    const JWKS = createRemoteJWKSet(
        new URL(`${process.env.CLIENT_URL}/api/auth/jwks`),
    );

    try {
        const { payload } = await jwtVerify(token, JWKS);

        // শুধুমাত্র vendor রোল থাকলে অনুমতি
        if (payload.role !== "vendor") {
            return res.status(403).send({
                msg: "আপনি vendor নন! এই কাজটি করার অনুমতি আপনার নেই।",
            });
        }

        req.user = payload;
        next();

    } catch (error) {
        return res.status(500).send({ msg: "Server Error!" });
    }
};




app.get('/', (req, res) => {
    res.send('Hello World!');
});

//menu

app.get('/menu', async (req, res) => {
    const { search, category, location } = req.query;

    const query = {
        status: "approved",
        isActive: true
    };

    if (search) {
        query.name = { $regex: search, $options: "i" };
    }

    if (category) {
        query.category = category;
    }

    if (location) {
        query.location = location;
    }

    const result = await menu.find(query).toArray();

    res.send(result);
});



app.get('/menu/:id', async (req, res) => {
    try {
        const { id } = req.params;

        // Validate MongoDB ID
        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid menu item ID"
            });
        }

        const result = await menu.findOne({
            _id: new ObjectId(id),
            status: "approved",
            isActive: true
        });

        if (!result) {
            return res.status(404).send({
                message: "Menu item not found or unavailable"
            });
        }

        res.send(result);

    } catch (error) {
        res.status(500).send({
            message: "Failed to fetch menu item"
        });
    }
});


app.post('/menu', verifyToken, verifyVendor, async (req, res) => {
    try {
        const {
            name,
            category,
            description,
            price,
            location,
            image
        } = req.body;

        // Required field validation
        if (
            !name?.trim() ||
            !category?.trim() ||
            !description?.trim() ||
            !location?.trim() ||
            !image?.trim() ||
            price === undefined ||
            price === null ||
            price === ""
        ) {
            return res.status(400).send({
                message: "All fields are required"
            });
        }

        const itemPrice = Number(price);

        if (!Number.isFinite(itemPrice) || itemPrice <= 0) {
            return res.status(400).send({
                message: "Price must be a valid positive number"
            });
        }

        // Get authenticated vendor
        const vendor = await users.findOne({
            email: req.user.email
        });

        if (!vendor) {
            return res.status(404).send({
                message: "Vendor not found"
            });
        }

        // Get vendor plan
        const isPremium = vendor.plan === "premium";

        // Count active menu items
        const activeItems = await menuItems.countDocuments({
            vendorId: vendor._id?.toString() || vendor.id,
            isActive: true
        });

        // Free plan limit
        if (!isPremium && activeItems >= 3) {
            return res.status(403).send({
                message: "Free plan allows maximum 3 active menu items. Upgrade to Premium."
            });
        }

        // Create menu item
        const newMenuItem = {
            name: name.trim(),
            category: category.trim(),
            description: description.trim(),
            price: itemPrice,
            location: location.trim(),
            image: image.trim(),

            vendorId: vendor._id?.toString() || vendor.id,
            vendorName: vendor.name,

            status: "pending",
            isActive: true,

            createdAt: new Date()
        };

        const result = await menuItems.insertOne(newMenuItem);

        res.status(201).send({
            success: true,
            message: "Menu item submitted for admin approval",
            insertedId: result.insertedId
        });

    } catch (error) {
        console.error("Add menu item error:", error);

        res.status(500).send({
            message: "Failed to add menu item"
        });
    }
});








app.post("/payments/checkout-verify", async (req, res) => {
    const { sessionId } = req.body;

    if (!sessionId) {
        return res.send({
            success: false,
            message: "Session ID is required",
        });
    }

    const {
        status,
        payment_status,
        customer_email,
        metadata,
        payment_intent,
    } = await stripe.checkout.sessions.retrieve(sessionId);

    // 1. Check if this is a used session
    // 2. Check if the session ID belongs to the currently logged-in user
    // 3. Insert sessionId into the payment Collection
    // 4. Update user information as a premium user

    if (status === "complete" && payment_status === "paid") {
        const sessionQuery = { sessionId };

        const existingPayment = await paymentCollection.findOne(sessionQuery);

        if (existingPayment) {
            return res.send({
                success: false,
                message: "Payment already verified",
            });
        }

        const payment = {
            sessionId,
            status,
            payment_status,
            customer_email,
            userId: metadata.userId,
            payment_date: new Date(),
            payment_intent,
        };

        const result = await paymentCollection.insertOne(payment);

        // Update the user table
        const query = {
            _id: new ObjectId(metadata.userId),
        };

        console.log("Updating user to premium:", query);

        const updatedDoc = {
            $set: {
                premium: true,
            },
        };

        const updateResult = await users.updateOne(query, updatedDoc);

        res.send({
            success: true,
            result,
            updateResult,
        });

        return;
    }

    res.send({
        success: false,
        message: "Payment verification failed",
    });
});



app.listen(PORT, () => {
    console.log(`Example app listening on port ${PORT}`);
});