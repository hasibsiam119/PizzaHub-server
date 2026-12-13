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
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
app.post("/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    let event;

    try {
        event = stripe.webhooks.constructEvent(
            req.body,
            req.headers["stripe-signature"],
            process.env.STRIPE_WEBHOOK_SECRET
        );
    } catch (error) {
        console.error("Webhook signature error:", error.message);
        return res.status(400).send({ message: "Invalid signature" });
    }

    try {
        if (event.type === "checkout.session.completed") {
            await activatePremium(event.data.object);
        }

        res.send({ received: true });

    } catch (error) {
        console.error("Webhook error:", error);
        res.status(500).send({ message: "Webhook failed" });
    }
});

app.use(express.json());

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
const orders = db.collection("orders")

const users = db.collection("user");
const paymentCollection = db.collection("payments")

paymentCollection.createIndex({ sessionId: 1 }, { unique: true }).catch(console.error);

async function activatePremium(session) {
    const userId = session.metadata?.userId;

    if (session.payment_status !== "paid" || !ObjectId.isValid(userId)) {
        return false;
    }

    await paymentCollection.updateOne(
        { sessionId: session.id },
        {
            $setOnInsert: {
                status: session.status,
                payment_status: session.payment_status,
                customer_email: session.customer_email,
                userId,
                payment_date: new Date(),
                payment_intent: session.payment_intent,
                amount: session.amount_total / 100,
                plan: "Premium"
            }
        },
        { upsert: true }
    );

    await users.updateOne(
        { _id: new ObjectId(userId) },
        { $set: { premium: true } }
    );

    return true;
}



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

        const user = await users.findOne({ email: payload.email });

        if (user?.blocked) {
            return res.status(403).send({ message: "Your account is blocked" });
        }

        req.user = payload;
        next();
    } catch (error) {
        return res.status(401).send({
            message: "Invalid or expired token"
        });
    }
};

const verifyRole = (role) => (req, res, next) => {
    if (req.user?.role !== role) {
        return res.status(403).send({ message: "Forbidden access" });
    }
    next();
};

const verifyAdmin = verifyRole("admin");
const verifyVendor = verifyRole("vendor");
const verifyCustomer = verifyRole("customer");




app.get('/', (req, res) => {
    res.send('Hello World!');
});

//menu

app.get('/menu', async (req, res) => {
    try {
        const { search, category, location, sort } = req.query;

        const query = {
            status: "approved",
            isActive: true
        };

        if (search) {
            const text = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            query.name = { $regex: text, $options: "i" };
        }

        if (category) {
            query.category = category;
        }

        if (location) {
            query.location = location;
        }

        let sortBy = { createdAt: -1, _id: -1 };

        if (sort === "price_asc") sortBy = { price: 1 };
        if (sort === "price_desc") sortBy = { price: -1 };

        const result = await menu.find(query).sort(sortBy).toArray();

        res.send(result);

    } catch (error) {
        console.error("Get menu error:", error);
        res.status(500).send({ message: "Failed to fetch menu" });
    }
});

// ---------------- Featured Menu ----------------

app.get('/menu/featured', async (req, res) => {
    try {
        const premiumVendors = await users
            .find({ premium: true }, { projection: { _id: 1 } })
            .toArray();

        const ids = premiumVendors.map((vendor) => vendor._id.toString());
        const base = { status: "approved", isActive: true };

        const premiumItems = await menu
            .find({ ...base, vendorId: { $in: ids } })
            .sort({ createdAt: -1 })
            .limit(6)
            .toArray();

        const otherItems = await menu
            .find({ ...base, vendorId: { $nin: ids } })
            .sort({ createdAt: -1 })
            .limit(6)
            .toArray();

        const result = [
            ...premiumItems.map((item) => ({ ...item, vendorPremium: true })),
            ...otherItems
        ].slice(0, 6);

        res.send(result);

    } catch (error) {
        console.error("Get featured menu error:", error);
        res.status(500).send({ message: "Failed to fetch featured items" });
    }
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

        // Expose the vendor's plan so the storefront can badge premium vendors.
        let vendorPremium = false;

        if (ObjectId.isValid(result.vendorId)) {
            const vendor = await users.findOne(
                { _id: new ObjectId(result.vendorId) },
                { projection: { premium: 1 } }
            );

            vendorPremium = vendor?.premium === true;
        }

        res.send({ ...result, vendorPremium });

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
            image,
            images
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
        const isPremium = vendor.premium === true;

        // Count active menu items
        const activeItems = await menu.countDocuments({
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
            images: Array.isArray(images) ? images.filter((url) => typeof url === "string" && url.trim()) : [],

            vendorId: vendor._id?.toString() || vendor.id,
            vendorName: vendor.businessName || vendor.name,

            status: "pending",
            isActive: true,

            createdAt: new Date()
        };

        const result = await menu.insertOne(newMenuItem);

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

// get menu by vendor ID

app.get('/menu/vendor/:vendorId', verifyToken, verifyVendor, async (req, res) => {
    try {
        const { vendorId } = req.params;

        if (!ObjectId.isValid(vendorId)) {
            return res.status(400).send({ message: "Invalid vendor ID" });
        }

        
        const vendor = await users.findOne({ email: req.user.email });

        if (!vendor || vendor._id.toString() !== vendorId) {
            return res.status(403).send({ message: "Forbidden access" });
        }

        // Vendors must see every one of their own items, including rejected
        // ones and items they have made unavailable, so they can manage them.
        const result = await menu
            .find({ vendorId })
            .sort({ createdAt: -1 }) 
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get vendor menu error:", error);
        res.status(500).send({ message: "Failed to fetch vendor menu" });
    }
});


// ---------------- Update menu item ----------------
app.patch('/menu/:id', verifyToken, verifyVendor, async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({ message: "Invalid menu item ID" });
        }

        const vendor = await users.findOne({ email: req.user.email });

        if (!vendor) {
            return res.status(404).send({ message: "Vendor not found" });
        }

        const vendorId = vendor._id.toString();
        const filter = { _id: new ObjectId(id), vendorId }; 

        const item = await menu.findOne(filter);

        if (!item) {
            return res.status(404).send({ message: "Menu item not found" });
        }

        const body = req.body || {};
        const updates = {};

       
        for (const field of ["name", "category", "description", "location", "image"]) {
            if (body[field] === undefined) continue;

            if (typeof body[field] !== "string" || !body[field].trim()) {
                return res.status(400).send({ message: `${field} cannot be empty` });
            }

            updates[field] = body[field].trim();
        }

        if (body.price !== undefined) {
            const price = Number(body.price);

            if (!Number.isFinite(price) || price <= 0) {
                return res.status(400).send({ message: "Price must be a valid positive number" });
            }

            updates.price = price;
        }
        if (Array.isArray(body.images)) {
            updates.images = body.images.filter((url) => typeof url === "string" && url.trim());
        }

       
        if (Object.keys(updates).length > 0) {
            updates.status = "pending";
        }

        if (body.isActive !== undefined) {
            if (typeof body.isActive !== "boolean") {
                return res.status(400).send({ message: "isActive must be true or false" });
            }

           
            if (body.isActive && !item.isActive && vendor.premium !== true) {
                const activeItems = await menu.countDocuments({ vendorId, isActive: true });

                if (activeItems >= 3) {
                    return res.status(403).send({
                        message: "Free plan allows maximum 3 active menu items. Upgrade to Premium."
                    });
                }
            }

            updates.isActive = body.isActive;
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).send({ message: "Nothing to update" });
        }

        updates.updatedAt = new Date();

        await menu.updateOne(filter, { $set: updates });

        res.send({ success: true, message: "Menu item updated" });

    } catch (error) {
        console.error("Update menu item error:", error);
        res.status(500).send({ message: "Failed to update menu item" });
    }
});


// ---------------- Delete menu item ----------------
app.delete('/menu/:id', verifyToken, verifyVendor, async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({ message: "Invalid menu item ID" });
        }

        const vendor = await users.findOne({ email: req.user.email });

        if (!vendor) {
            return res.status(404).send({ message: "Vendor not found" });
        }

        const result = await menu.deleteOne({
            _id: new ObjectId(id),
            vendorId: vendor._id.toString() 
        });

        if (result.deletedCount === 0) {
            return res.status(404).send({ message: "Menu item not found" });
        }

        res.send({ success: true, message: "Menu item deleted" });

    } catch (error) {
        console.error("Delete menu item error:", error);
        res.status(500).send({ message: "Failed to delete menu item" });
    }
});

// ---------------- Orders ----------------


app.post('/orders', verifyToken, verifyCustomer, async (req, res) => {
    try {
        if (req.user.role !== "customer") {
            return res.status(403).send({ message: "Only customers can place orders" });
        }

        const { menuId, deliveryDate, deliveryAddress, message } = req.body;

        if (!ObjectId.isValid(menuId) || !deliveryDate || !deliveryAddress?.trim()) {
            return res.status(400).send({ message: "All fields are required" });
        }

        const date = new Date(deliveryDate);

        if (Number.isNaN(date.getTime())) {
            return res.status(400).send({ message: "Invalid delivery date" });
        }

        const item = await menu.findOne({
            _id: new ObjectId(menuId),
            status: "approved",
            isActive: true
        });

        if (!item) {
            return res.status(404).send({ message: "Menu item not found" });
        }

        const start = new Date(date);
        start.setUTCHours(0, 0, 0, 0);
        const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);

        const duplicate = await orders.findOne({
            userEmail: req.user.email,
            menuId,
            deliveryDate: { $gte: start, $lt: end },
            status: { $in: ["pending", "accepted"] }
        });

        if (duplicate) {
            return res.status(409).send({
                message: "You already have an order for this item on this date"
            });
        }

        const result = await orders.insertOne({
            menuId,
            itemName: item.name,
            itemImage: item.image,
            price: item.price,
            vendorId: item.vendorId,
            vendorName: item.vendorName,
            userEmail: req.user.email,
            customerName: req.user.name,
            message: message?.trim() || "",
            deliveryDate: date,
            deliveryAddress: deliveryAddress.trim(),
            status: "pending",
            requestDate: new Date()
        });

        res.status(201).send({ success: true, insertedId: result.insertedId });

    } catch (error) {
        console.error("Create order error:", error);
        res.status(500).send({ message: "Failed to create order" });
    }
});

//order get api
app.get('/orders', verifyToken, verifyCustomer, async (req, res) => {
    try {
        const result = await orders
            .find({ userEmail: req.user.email })
            .sort({ requestDate: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get orders error:", error);
        res.status(500).send({ message: "Failed to fetch orders" });
    }
});

// ---------------- Customer: Overview ----------------

app.get('/orders/overview', verifyToken, verifyCustomer, async (req, res) => {
    try {
        const userEmail = req.user.email;

        const [total, pending, accepted, rejected] = await Promise.all([
            orders.countDocuments({ userEmail }),
            orders.countDocuments({ userEmail, status: "pending" }),
            orders.countDocuments({ userEmail, status: "accepted" }),
            orders.countDocuments({ userEmail, status: "rejected" })
        ]);

        res.send({ total, pending, accepted, rejected });

    } catch (error) {
        console.error("Get customer overview error:", error);
        res.status(500).send({ message: "Failed to fetch overview" });
    }
});

// order details
app.get('/orders/:id', verifyToken, verifyCustomer, async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({ message: "Invalid order ID" });
        }

        const order = await orders.findOne({
            _id: new ObjectId(id),
            userEmail: req.user.email
        });

        if (!order) {
            return res.status(404).send({ message: "Order not found" });
        }

        res.send(order);

    } catch (error) {
        console.error("Get order error:", error);
        res.status(500).send({ message: "Failed to fetch order" });
    }
});


// pending order cancel
app.patch('/orders/:id/cancel', verifyToken, verifyCustomer, async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({ message: "Invalid order ID" });
        }

        const result = await orders.updateOne(
            {
                _id: new ObjectId(id),
                userEmail: req.user.email,  
                status: "pending"           
            },
            { $set: { status: "cancelled", cancelledAt: new Date() } }
        );

        if (result.modifiedCount === 0) {
            return res.status(400).send({ message: "This order cannot be cancelled" });
        }

        res.send({ success: true, message: "Order cancelled" });

    } catch (error) {
        console.error("Cancel order error:", error);
        res.status(500).send({ message: "Failed to cancel order" });
    }
});


// ---------------- Vendor Orders ----------------


app.get('/vendor/orders', verifyToken, verifyVendor, async (req, res) => {
    try {
        const vendor = await users.findOne({ email: req.user.email });

        if (!vendor) {
            return res.status(404).send({ message: "Vendor not found" });
        }

        const result = await orders
            .find({ vendorId: vendor._id.toString() })
            .sort({ requestDate: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get vendor orders error:", error);
        res.status(500).send({ message: "Failed to fetch orders" });
    }
});



app.patch('/vendor/orders/:id', verifyToken, verifyVendor, async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body || {};

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({ message: "Invalid order ID" });
        }

        if (!["accepted", "rejected"].includes(status)) {
            return res.status(400).send({ message: "Status must be accepted or rejected" });
        }

        const vendor = await users.findOne({ email: req.user.email });

        if (!vendor) {
            return res.status(404).send({ message: "Vendor not found" });
        }

        const result = await orders.updateOne(
            {
                _id: new ObjectId(id),
                vendorId: vendor._id.toString(),   
                status: "pending"                  
            },
            { $set: { status, updatedAt: new Date() } }
        );

        if (result.modifiedCount === 0) {
            return res.status(400).send({ message: "This order cannot be updated" });
        }

        res.send({ success: true, message: `Order ${status}` });

    } catch (error) {
        console.error("Update order error:", error);
        res.status(500).send({ message: "Failed to update order" });
    }
});

// admin 



// all user , filter and search
app.get('/admin/users', verifyToken, verifyAdmin, async (req, res) => {
    try {
        const { search, role } = req.query;
        const query = {};

        if (search) {
            const text = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

            query.$or = [
                { name: { $regex: text, $options: "i" } },
                { email: { $regex: text, $options: "i" } }
            ];
        }

        if (role) {
            query.role = role;
        }

        const result = await users.find(query).sort({ createdAt: -1 }).toArray();

        res.send(result);

    } catch (error) {
        console.error("Get users error:", error);
        res.status(500).send({ message: "Failed to fetch users" });
    }
});


// block / unblock
app.patch('/admin/users/:id', verifyToken, verifyAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { blocked } = req.body || {};

        if (!ObjectId.isValid(id) || typeof blocked !== "boolean") {
            return res.status(400).send({ message: "Invalid request" });
        }

      
        const result = await users.updateOne(
            { _id: new ObjectId(id), email: { $ne: req.user.email } },
            { $set: { blocked } }
        );

        if (result.matchedCount === 0) {
            return res.status(400).send({ message: "This user cannot be updated" });
        }

        res.send({ success: true, message: blocked ? "User blocked" : "User unblocked" });

    } catch (error) {
        console.error("Block user error:", error);
        res.status(500).send({ message: "Failed to update user" });
    }
});



// all menu item serach and filter

app.get('/admin/menu', verifyToken, verifyAdmin, async (req, res) => {
    try {
        const { search, status, category } = req.query;
        const query = {};

        if (search) {
            const text = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            query.name = { $regex: text, $options: "i" };
        }

        if (status) query.status = status;
        if (category) query.category = category;

        const result = await menu.find(query).sort({ createdAt: -1 }).toArray();

        res.send(result);

    } catch (error) {
        console.error("Get admin menu error:", error);
        res.status(500).send({ message: "Failed to fetch menu items" });
    }
});


// approve, reject or status change
app.patch('/admin/menu/:id', verifyToken, verifyAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body || {};

        if (!ObjectId.isValid(id) || !["pending", "approved", "rejected"].includes(status)) {
            return res.status(400).send({ message: "Invalid request" });
        }

        const result = await menu.updateOne(
            { _id: new ObjectId(id) },
            { $set: { status, updatedAt: new Date() } }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({ message: "Menu item not found" });
        }

        res.send({ success: true, message: `Item ${status}` });

    } catch (error) {
        console.error("Update item status error:", error);
        res.status(500).send({ message: "Failed to update status" });
    }
});


// item delete
app.delete('/admin/menu/:id', verifyToken, verifyAdmin, async (req, res) => {
    try {
        const { id } = req.params;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({ message: "Invalid menu item ID" });
        }

        const result = await menu.deleteOne({ _id: new ObjectId(id) });

        if (result.deletedCount === 0) {
            return res.status(404).send({ message: "Menu item not found" });
        }

        res.send({ success: true, message: "Menu item deleted" });

    } catch (error) {
        console.error("Admin delete item error:", error);
        res.status(500).send({ message: "Failed to delete item" });
    }
});

//transactions

app.get('/admin/transactions', verifyToken, verifyAdmin, async (req, res) => {
    try {
        const payments = await paymentCollection
            .find()
            .sort({ payment_date: -1 })
            .toArray();

        const result = await Promise.all(
            payments.map(async (payment) => {
                const vendor = ObjectId.isValid(payment.userId)
                    ? await users.findOne(
                        { _id: new ObjectId(payment.userId) },
                        { projection: { name: 1, email: 1 } }
                    )
                    : null;

                return { ...payment, vendor };
            })
        );

        res.send(result);

    } catch (error) {
        console.error("Get transactions error:", error);
        res.status(500).send({ message: "Failed to fetch transactions" });
    }
});

// ---------------- Admin: Overview ----------------

app.get('/admin/overview', verifyToken, verifyAdmin, async (req, res) => {
    try {
        const [
            totalUsers,
            totalVendors,
            totalCustomers,
            totalMenuItems,
            pendingMenuItems,
            totalTransactions
        ] = await Promise.all([
            users.countDocuments(),
            users.countDocuments({ role: "vendor" }),
            users.countDocuments({ role: "customer" }),
            menu.countDocuments(),
            menu.countDocuments({ status: "pending" }),
            paymentCollection.countDocuments()
        ]);

        res.send({
            totalUsers,
            totalVendors,
            totalCustomers,
            totalMenuItems,
            pendingMenuItems,
            totalTransactions
        });

    } catch (error) {
        console.error("Get overview error:", error);
        res.status(500).send({ message: "Failed to fetch overview" });
    }
});



// ---------------- Vendor: Overview ----------------

app.get('/vendor/overview', verifyToken, verifyVendor, async (req, res) => {
    try {
        const vendor = await users.findOne({ email: req.user.email });

        if (!vendor) {
            return res.status(404).send({ message: "Vendor not found" });
        }

        const vendorId = vendor._id.toString();

        const [totalMenuItems, activeMenuItems, pendingOrders, acceptedOrders] =
            await Promise.all([
                menu.countDocuments({ vendorId }),
                menu.countDocuments({ vendorId, isActive: true }),
                orders.countDocuments({ vendorId, status: "pending" }),
                orders.countDocuments({ vendorId, status: "accepted" })
            ]);

        res.send({
            totalMenuItems,
            activeMenuItems,
            pendingOrders,
            acceptedOrders,
            plan: vendor.premium === true ? "Premium" : "Free"
        });

    } catch (error) {
        console.error("Get vendor overview error:", error);
        res.status(500).send({ message: "Failed to fetch overview" });
    }
});








app.post("/payments/checkout-verify", async (req, res) => {
    try {
        const { sessionId } = req.body;

        if (!sessionId) {
            return res.status(400).send({ success: false, message: "Session ID is required" });
        }

        const session = await stripe.checkout.sessions.retrieve(sessionId);
        const success = await activatePremium(session);

        res.send({
            success,
            message: success ? "Payment verified" : "Payment verification failed"
        });

    } catch (error) {
        console.error("Verify payment error:", error);
        res.status(500).send({ success: false, message: "Payment verification failed" });
    }
});



app.listen(PORT, () => {
    console.log(`Example app listening on port ${PORT}`);
});

export default app