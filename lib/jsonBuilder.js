var _ = require('lodash'),
    util = require('util'),
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    async = require('async'),
    Q = require('q');


function JsonBuilder(){
    var doc = {};
    var visitors = [];
    this.build = function(values, next){

        async.forEach(values, function(value, callback){
            var visitor = getVisitor(value);
            Q.when(value.accept(visitor), function(){
                var json = visitor.toJson();
                if (!_.isNil(json)){
                    doc[value.fieldPath] = json;
                }
                callback();
            }, function(err){
                callback(err);
            })
        }, function(err){
            if (err){
                return next(err);
            }
            next(null, doc);
        });

    }
}

util.inherits(JsonBuilder, JsonObjectVisitor);

function getVisitor(attribute){
    var type = attribute.type;
    var visitor = null;
    if (type === FIELD_TYPES.OBJECT)
    {
        visitor = new JsonObjectVisitor();
    }else if (type === FIELD_TYPES.ARRAY){
        visitor = new JsonArrayVisitor();
    }else{
        visitor = new JsonAttributeVisitor();
    }
    return visitor;
}



function JsonAttributeVisitor(){
    this.attribute = null;
    this.json = null;
}

JsonAttributeVisitor.prototype.visit = function(attribute){
    this.attribute = attribute;
    if (!attribute.ignore) {
        this.json = attribute.value;
    }
}

JsonAttributeVisitor.prototype.toJson = function(){
    return this.json;
}

function JsonObjectVisitor(){
    JsonAttributeVisitor.call(this);
    this.visitorStack = [];
}

JsonObjectVisitor.prototype.visit = function(attribute){

    if (!this.attribute)
    {
        this.attribute = attribute;
    }else {
        var visitor = _.head(this.visitorStack);
        if (!visitor) {
            visitor = getVisitor(attribute);
            this.visitorStack.push(visitor);
        }
        visitor.visit(attribute);
    }
}

JsonObjectVisitor.prototype.endChild = function(key, json){
    if (!_.isObject(json) || _.keys(json).length > 0) {
        if (this.json == null)
        {
            this.json = {};
        }
        this.json[key] = json;
    }
}

JsonObjectVisitor.prototype.end = function(attribute){
    var v = _.head(this.visitorStack);
    if (v) {
        //
        if (v.attribute === attribute) {
            this.visitorStack.pop();
            var json = v.toJson();
            if (!_.isNil(json)) {
                this.endChild(v.attribute.fieldPath, json);
            }
        } else {
            // A child's visitor is complete, not this one
            v.end(attribute);
        }
    }
}

util.inherits(JsonObjectVisitor, JsonAttributeVisitor);

function JsonArrayVisitor(){
    JsonObjectVisitor.call(this);
    this.json = [];
}

JsonArrayVisitor.prototype.endChild = function(key, json) {
    if (!_.isObject(json) || _.keys(json).length > 0) {
        this.json.push(json);
    }
}

util.inherits(JsonArrayVisitor, JsonObjectVisitor);

/**
 * This is the root
 * @constructor
 */
function JsonDocument(values){

    this.build = function(values){

    }
}





module.exports = JsonBuilder;
